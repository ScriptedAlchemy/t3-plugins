import type { ActivityEntry, ActivitySnapshot } from "t3_api/ui";
import { describe, expect, it } from "@rstest/core";

import {
  captureFollowEntry,
  currentFollowEntry,
  followActor,
  followedActor,
  heldBackActivity,
  initialFollowSelection,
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
    expect(currentFollowEntry(state, initialFollowSelection)).toEqual(ownWork);
  });

  it("keeps the selected actor stable while background children produce newer work", () => {
    const first = entry("first");
    const child = entry("child-work", "child");
    const state = snapshot([first, child]);
    expect(followedActor(state, initialFollowSelection)).toBe("parent");
    expect(currentFollowEntry(state, initialFollowSelection)).toEqual(first);
    const selected = followActor("child");
    expect(currentFollowEntry(state, selected)).toEqual(child);
    const updated = snapshot([first, child, entry("new-parent-work")]);
    expect(currentFollowEntry(updated, selected)).toEqual(child);
    // An agent that is not in the snapshot cannot be followed: the panel follows the default one.
    expect(followedActor(updated, followActor("missing"))).toBe("parent");
  });

  it("keeps concrete child work visible when its parent's subagent card updates later", () => {
    const card: ActivityEntry = { ...entry("child-card", "child"), kind: "subagent" };
    const selected = followActor("child");
    expect(currentFollowEntry(snapshot([card]), selected)).toEqual(card);
    const childWork = entry("child-file", "child");
    const updatedCard = { ...card, title: "Child completed" };
    const state = snapshot([childWork, updatedCard]);
    expect(currentFollowEntry(state, selected)).toEqual(childWork);
    const inspectingCard = captureFollowEntry(selected, updatedCard, updatedCard.id);
    expect(currentFollowEntry(state, inspectingCard)).toEqual(updatedCard);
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
    expect(currentFollowEntry(state, initialFollowSelection)).toEqual(browser);
    const inspected = captureFollowEntry(initialFollowSelection, pending, pending.id);
    expect(currentFollowEntry(state, inspected)).toEqual(pending);
    expect(currentFollowEntry(state, followActor(inspected.actorId))).toEqual(browser);

    const resolved: ActivityEntry = {
      ...pending,
      status: "completed",
      targets: [{ ...browser.targets[0]! }],
    };
    expect(currentFollowEntry(snapshot([browser, resolved]), initialFollowSelection)).toEqual(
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
    expect(currentFollowEntry(snapshot([pending, otherBrowser]), selected)).toEqual(pending);
    expect(currentFollowEntry(snapshot([otherBrowser]), selected)).toBeNull();
  });

  it("retains the inspected entry through new activity, eviction and same-item revisions until resume", () => {
    const original = entry("first");
    const paused = captureFollowEntry(initialFollowSelection, original, original.id);
    const revised = { ...original, title: "Updated output", status: "running" as const };
    const newer = entry("second");
    expect(currentFollowEntry(snapshot([revised, newer]), paused)).toEqual(original);
    expect(currentFollowEntry({ ...snapshot([newer]), truncated: true }, paused)).toEqual(original);
    expect(currentFollowEntry(snapshot([revised, newer]), followActor(paused.actorId))).toEqual(newer);
  });

  it("clears paused activity on deletion and follows a selected child", () => {
    const original = entry("first");
    const paused = captureFollowEntry(initialFollowSelection, original, original.id);
    expect(currentFollowEntry({ ...snapshot([original]), status: "deleted" }, paused)).toBeNull();
    const child = entry("child-work", "child");
    expect(currentFollowEntry(snapshot([original, child]), followActor("child"))).toEqual(child);
  });

  it("follows the default actor while a chosen one is gone, and returns to it when it is back", () => {
    const parentWork = entry("parent-work");
    const chosen = followActor("child");
    const withoutChild = { ...snapshot([parentWork]), actors: [snapshot([]).actors[0]!] };
    expect(followedActor(withoutChild, chosen)).toBe("parent");
    expect(currentFollowEntry(withoutChild, chosen)).toEqual(parentWork);
    // A reconnect that has not loaded its agents yet keeps the choice.
    expect(followedActor({ ...withoutChild, status: "synchronizing", actors: [] }, chosen)).toBe("child");
    const childWork = entry("child-work", "child");
    expect(currentFollowEntry(snapshot([parentWork, childWork]), chosen)).toEqual(childWork);
    // A paused view keeps the agent it holds.
    const paused = captureFollowEntry(chosen, childWork, childWork.id);
    expect(followedActor(withoutChild, paused)).toBe("child");
    expect(currentFollowEntry(withoutChild, paused)).toEqual(childWork);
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
    expect(currentFollowEntry(snapshot([moved]), paused)).toEqual(held);
    expect(heldBackActivity(snapshot([held, entry("newer")]), paused)).toBe(true);
    expect(heldBackActivity({ ...snapshot([failed]), status: "deleted" }, paused)).toBe(false);
    expect(heldBackActivity(snapshot([failed]), followActor(null))).toBe(false);
    // Evicted from a truncated snapshot: nothing newer to report.
    expect(heldBackActivity({ ...snapshot([]), truncated: true }, paused)).toBe(false);
  });

  it("pauses on the first file and preserves an explicit tool selection", () => {
    const edit: ActivityEntry = {
      ...entry("edit"),
      targets: [
        { kind: "activity", ...scope, itemId: "edit" },
        { kind: "file", ...scope, path: "notes.ts" },
        { kind: "file", ...scope, path: "other.ts" },
      ],
    };
    const paused = captureFollowEntry(initialFollowSelection, edit, edit.id);
    expect(selectedResource(paused)).toMatchObject({ kind: "file", path: "notes.ts" });

    const inspected = captureFollowEntry(paused, edit, edit.id, 0);
    expect(selectedResource(inspected)).toMatchObject({ kind: "activity", itemId: "edit" });
    const retained = captureFollowEntry(inspected, edit, "newer");
    expect(selectedResource(retained)).toMatchObject({ kind: "activity", itemId: "edit" });
  });

  it("shows the tool call when it is the only target", () => {
    const tool: ActivityEntry = {
      ...entry("tool"),
      targets: [{ kind: "activity", ...scope, itemId: "tool" }],
    };
    const paused = captureFollowEntry(initialFollowSelection, tool, tool.id);
    expect(selectedResource(paused)).toMatchObject({ kind: "activity", itemId: "tool" });
  });

  it("keeps following new work when there was nothing to pause", () => {
    const tool = entry("next");
    const empty = captureFollowEntry(initialFollowSelection, null, undefined);
    expect(currentFollowEntry(snapshot([]), empty)).toBeNull();
    expect(currentFollowEntry(snapshot([tool]), empty)).toEqual(tool);
  });
});

function selectedResource(selection: ReturnType<typeof captureFollowEntry>) {
  if (selection.mode !== "paused") throw new Error("Expected Follow to pause");
  return selection.captured.targets[selection.targetIndex];
}
