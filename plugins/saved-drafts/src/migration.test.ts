import { expect, it } from "@rstest/core";
import { history } from "./history.ts";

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
  const old = { thread: content };
  const migrate = () =>
    history.importDrafts({
      storage,
      isSentMessage: () => true,
      drafts: old,
      hash: (text) => text.length,
      sessions: { thread: { environmentId: "remote" } },
    });
  expect(migrate()).toEqual(old);
  full = false;
  expect(migrate()).toEqual({});
  expect(migrate()).toEqual({});
  expect(history.readDraftVersions(storage, () => true)).toHaveLength(2);
  expect(history.readDraftVersions(storage, () => true)).toContainEqual(
    expect.objectContaining({
      draftKey: "thread",
      content,
      session: { environmentId: "remote" },
    }),
  );
  expect(values.get(key)).toBe(JSON.stringify(pending));
});
