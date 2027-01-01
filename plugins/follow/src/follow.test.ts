import type { ActivityEntry, ActivitySnapshot } from "t3_api/ui";
import { describe, expect, it } from "@rstest/core";

import {
  captureFollowEntry,
  currentFollowEntry,
  followActor,
  followedActor,
  heldBackActivity,
  initialFollowSelection,
  preferredTarget,
} from "./follow.ts";

const scope = { environmentId: "environment", projectId: "project", threadId: "thread" };
const entry = (id: string, actorId = "parent"): ActivityEntry => ({
  id,
  itemId: id,
  actorId,
  runId: "run",
  kind: "command_execution",
  title: id,
  status: "completed",
  updatedAt: "2026-12-02T00:00:00.000Z",
  targets: [],
});
const snapshot = (entries: readonly ActivityEntry[]): ActivitySnapshot => ({
  scope,
  status: "live",
  sequence: entries.length,
  actors: [
    { id: "parent", label: "Parent", environmentId: "environment", sourceThreadId: "thread" },
    {
      id: "child",
      label: "Child",
      environmentId: "environment",
      sourceThreadId: "thread",
      parentId: "parent",
    },
  ],
  entries,
  truncated: false,
});

describe("follow selection", () => {
  it("defaults to the active thread's actor when that thread retains parent lineage", () => {
    const ownWork = entry("child-thread-work", "scoped-child");
    const state: ActivitySnapshot = {
      ...snapshot([ownWork]),
      scope: { ...scope, threadId: "child-thread" },
      actors: [
        {
          id: "scoped-child",
          label: "Scoped child",
          environmentId: scope.environmentId,
          sourceThreadId: "child-thread",
          parentId: "ancestor-outside-this-scope",
        },
        {
          id: "other-root",
          label: "Other root",
          environmentId: scope.environmentId,
          sourceThreadId: "other-thread",
        },
      ],
    };
    expect(followedActor(state, initialFollowSelection)).toBe("scoped-child");
    expect(currentFollowEntry(state, initialFollowSelection)).toBe(ownWork);
  });

  it("keeps the selected actor stable while background children produce newer work", () => {
    const first = entry("first");
    const child = entry("child-work", "child");
    const state = snapshot([first, child]);
    expect(followedActor(state, initialFollowSelection)).toBe("parent");
    expect(currentFollowEntry(state, initialFollowSelection)).toBe(first);
    const selected = followActor("child");
    expect(currentFollowEntry(state, selected)).toBe(child);
    const updated = snapshot([first, child, entry("new-parent-work")]);
    expect(currentFollowEntry(updated, selected)).toBe(child);
    // An agent that is not in the snapshot cannot be followed: the panel follows the default one.
    expect(followedActor(updated, followActor("missing"))).toBe("parent");
  });

  it("keeps concrete child work visible when its parent's subagent card updates later", () => {
    const card: ActivityEntry = { ...entry("child-card", "child"), kind: "subagent" };
    const selected = followActor("child");
    expect(currentFollowEntry(snapshot([card]), selected)).toBe(card);
    const childWork = entry("child-file", "child");
    const updatedCard = { ...card, title: "Child completed" };
    const state = snapshot([childWork, updatedCard]);
    expect(currentFollowEntry(state, selected)).toBe(childWork);
    const inspectingCard = captureFollowEntry(selected, updatedCard, updatedCard.id);
    expect(currentFollowEntry(state, inspectingCard)).toBe(updatedCard);
  });

  it("keeps the latest concrete view while a newer tool has only opaque in-flight activity", () => {
    const browser: ActivityEntry = {
      ...entry("open-browser"),
      kind: "dynamic_tool",
      targets: [{ kind: "preview", ...scope, tabId: "tab" }],
    };
    const pending: ActivityEntry = {
      ...entry("navigate-browser"),
      kind: "dynamic_tool",
      status: "running",
      targets: [{ kind: "activity", ...scope, itemId: "navigate-browser" }],
    };
    const state = snapshot([browser, pending]);
    expect(currentFollowEntry(state, initialFollowSelection)).toBe(browser);
    const inspected = captureFollowEntry(initialFollowSelection, pending, pending.id);
    expect(currentFollowEntry(state, inspected)).toBe(pending);
    expect(currentFollowEntry(state, followActor(inspected.actorId))).toBe(browser);

    const resolved: ActivityEntry = {
      ...pending,
      status: "completed",
      targets: [{ ...browser.targets[0]! }],
    };
    expect(currentFollowEntry(snapshot([browser, resolved]), initialFollowSelection)).toBe(
      resolved,
    );
  });

  it("falls back to the selected actor's opaque work without borrowing another actor's resource", () => {
    const otherBrowser: ActivityEntry = {
      ...entry("parent-browser"),
      kind: "dynamic_tool",
      targets: [{ kind: "preview", ...scope, tabId: "parent-tab" }],
    };
    const pending: ActivityEntry = {
      ...entry("child-tool", "child"),
      kind: "dynamic_tool",
      status: "running",
      targets: [{ kind: "activity", ...scope, itemId: "child-tool" }],
    };
    const selected = followActor("child");
    expect(currentFollowEntry(snapshot([pending, otherBrowser]), selected)).toBe(pending);
    expect(currentFollowEntry(snapshot([otherBrowser]), selected)).toBeNull();
  });

  it("retains the inspected entry through new activity, eviction and same-item revisions until resume", () => {
    const original = entry("first");
    const paused = captureFollowEntry(initialFollowSelection, original, original.id);
    const revised = { ...original, title: "Updated output", status: "running" as const };
    const newer = entry("second");
    expect(currentFollowEntry(snapshot([revised, newer]), paused)).toBe(original);
    expect(currentFollowEntry({ ...snapshot([newer]), truncated: true }, paused)).toBe(original);
    expect(currentFollowEntry(snapshot([revised, newer]), followActor(paused.actorId))).toBe(newer);
  });

  it("clears paused activity on deletion and follows a selected child", () => {
    const original = entry("first");
    const paused = captureFollowEntry(initialFollowSelection, original, original.id);
    expect(currentFollowEntry({ ...snapshot([original]), status: "deleted" }, paused)).toBeNull();
    const child = entry("child-work", "child");
    expect(currentFollowEntry(snapshot([original, child]), followActor("child"))).toBe(child);
  });

  it("follows the default actor while a chosen one is gone, and returns to it when it is back", () => {
    const parentWork = entry("parent-work");
    const chosen = followActor("child");
    const withoutChild = { ...snapshot([parentWork]), actors: [snapshot([]).actors[0]!] };
    expect(followedActor(withoutChild, chosen)).toBe("parent");
    expect(currentFollowEntry(withoutChild, chosen)).toBe(parentWork);
    // A reconnect that has not loaded its agents yet keeps the choice.
    expect(followedActor({ ...withoutChild, status: "synchronizing", actors: [] }, chosen)).toBe("child");
    const childWork = entry("child-work", "child");
    expect(currentFollowEntry(snapshot([parentWork, childWork]), chosen)).toBe(childWork);
    // A paused view keeps the agent it holds.
    const paused = captureFollowEntry(chosen, childWork, childWork.id);
    expect(followedActor(withoutChild, paused)).toBe("child");
    expect(currentFollowEntry(withoutChild, paused)).toBe(childWork);
  });

  it("tells a paused view that the held entry changed, without changing what it shows", () => {
    const held: ActivityEntry = {
      ...entry("held"),
      status: "running",
      targets: [{ kind: "file", ...scope, path: "a.ts" }],
    };
    const paused = captureFollowEntry(initialFollowSelection, held, held.id);
    expect(heldBackActivity(snapshot([held]), paused)).toBe(false);
    const failed = { ...held, status: "failed" as const };
    expect(heldBackActivity(snapshot([failed]), paused)).toBe(true);
    const moved = { ...held, targets: [{ kind: "file" as const, ...scope, path: "b.ts" }] };
    expect(heldBackActivity(snapshot([moved]), paused)).toBe(true);
    expect(currentFollowEntry(snapshot([moved]), paused)).toBe(held);
    expect(heldBackActivity(snapshot([held, entry("newer")]), paused)).toBe(true);
    expect(heldBackActivity({ ...snapshot([failed]), status: "deleted" }, paused)).toBe(false);
    expect(heldBackActivity(snapshot([failed]), followActor(null))).toBe(false);
    // Evicted from a truncated snapshot: nothing newer to report.
    expect(heldBackActivity({ ...snapshot([]), truncated: true }, paused)).toBe(false);
  });

  it("opens an entry at what it touched, not at the tool call, which cannot be opened", () => {
    const read: ActivityEntry = {
      ...entry("read"),
      targets: [
        { kind: "activity", ...scope, itemId: "read" },
        { kind: "file", ...scope, path: "notes.ts" },
      ],
    };
    expect(preferredTarget(read)).toBe(1);
    expect(captureFollowEntry(initialFollowSelection, read, read.id)).toMatchObject({ targetIndex: 1 });
    const opaque: ActivityEntry = { ...entry("tool"), targets: [{ kind: "activity", ...scope, itemId: "tool" }] };
    expect(preferredTarget(opaque)).toBe(0);
    expect(preferredTarget(null)).toBe(0);
    // A target the user picked is kept.
    const paused = captureFollowEntry(initialFollowSelection, read, read.id, 0);
    expect(captureFollowEntry(paused, read, read.id)).toMatchObject({ targetIndex: 0 });
  });
});
