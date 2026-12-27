import { expect, it } from "@rstest/core";
import { history } from "./history.ts";
import { createDraftSync } from "./sync.ts";

it("keeps the shared draft until storage accepts it and leaves a pending send untouched", () => {
  const content = {
    prompt: "still editing",
    attachments: [{ id: "image", dataUrl: "data:image/png;base64,AQ==" }],
  };
  const pending = {
    id: "pending",
    draftKey: "other",
    replaces: [],
    savedAt: 1,
    startedAt: 1,
    sending: true,
    content: {
      ...content,
      sent: {
        deliveries: [{ messageId: "message" }] as const,
        attempt: "first",
        runtimeMode: "read-only",
      },
    },
  };
  const key = "t3code:composer-draft:v1:pending";
  const values = new Map([[key, JSON.stringify(pending)]]);
  let full = true;
  const storage = {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (id: string) => values.get(id) ?? null,
    setItem: (id: string, value: string) => {
      if (full) throw new Error("quota");
      values.set(id, value);
    },
    removeItem: (id: string) => {
      values.delete(id);
    },
  };
  let old: Record<string, typeof content> = { thread: content };
  const adopted: unknown[] = [];
  const tab = createDraftSync({
    storage,
    history: () => history,
    hash: (text) => text.length,
    environmentId: String,
    isSentMessage: () => true,
    isComposerInUse: () => false,
    isRuntimeModeAbove: () => false,
    readContents: () => ({}),
    readSessions: () => ({ thread: { environmentId: "remote" } }),
    readOldContents: () => old,
    dropOldContents: () => {
      old = {};
    },
    readSends: () => new Map(),
    readSent: (): typeof content & { sent?: typeof pending.content.sent } => pending.content,
    adoptSent: (version) => {
      adopted.push(version);
    },
    forgetSent: () => {},
    hasLocalAttachments: () => false,
    belongsToEnvironment: () => false,
    show: () => false,
    update: () => {},
    isUnsaved: () => false,
  });
  tab.open(old);
  expect(old.thread).toEqual(content);
  full = false;
  tab.sync();
  expect(old).toEqual({});
  expect(history.readDraftVersions(storage, () => true)).toContainEqual(
    expect.objectContaining({
      draftKey: "thread",
      content,
      session: { environmentId: "remote" },
    }),
  );
  expect(adopted).toContainEqual(pending);
  expect(values.get(key)).toBe(JSON.stringify(pending));
});
