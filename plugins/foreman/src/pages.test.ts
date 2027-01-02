import { expect, test } from "@rstest/core";
import { join, split } from "./pages.ts";
import { initial } from "./rules.ts";
import type { StoredBoard } from "./stored.ts";

const program: StoredBoard = {
  ...initial,
  waves: [{ id: "W", title: "Release" }],
  tasks: Array.from({ length: 118 }, (_, index) => ({
    id: "T" + index,
    title: "Integration",
    waveId: "W",
    owner: "Agent",
    needs: [],
    brief: "🌐".repeat(200),
    status: "waiting",
    attempt: 0,
    receipt: null,
    evidence: null,
  })),
};

test("large programs round trip at one revision within T3's UTF-8 record limits", () => {
  const pages = split(program)!;
  expect(pages.length).toBeGreaterThan(1);
  for (const page of pages) expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(65_536);
  expect(join(pages)).toEqual(program);
  expect(
    split({ ...program, tasks: [...program.tasks, ...program.tasks, ...program.tasks] }),
  ).toBeUndefined();
});

test("long reports evict old history without discarding tasks", () => {
  const history = Array.from({ length: 100 }, (_, i) => ({
    taskId: "T" + i,
    message: "x".repeat(2048),
    at: "2027-01-01T00:00:00Z",
  }));
  const restored = join(split({ ...program, history })!);
  expect(restored.tasks).toEqual(program.tasks);
  expect(restored.history).toEqual(history.slice(-restored.history.length));
  expect(restored.history.length).toBeLessThan(history.length);
});
