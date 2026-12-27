import { expect, test } from "@rstest/core";
import type { ModelEvaluationRecord } from "t3_api/contracts";
import { summarize } from "./compare.ts";

const sample: ModelEvaluationRecord = {
  runId: "run" as ModelEvaluationRecord["runId"], threadId: "thread" as ModelEvaluationRecord["threadId"], projectId: "project" as ModelEvaluationRecord["projectId"],
  scope: "turn", runOutcome: "completed",
  modelSelection: { instanceId: "candidate" as ModelEvaluationRecord["modelSelection"]["instanceId"], model: "model" },
  evaluatorSelection: { instanceId: "judge" as ModelEvaluationRecord["modelSelection"]["instanceId"], model: "judge" },
  rubricVersion: "1", at: "2026-12-26T00:00:00.000Z",
  status: "scored", reason: null, promptChars: 48, evidenceChars: 72,
  verdict: {
    outcome: "scored", taskCategory: "coding", confidence: "medium",
    scores: { taskCompletion: 3, correctness: 3, instructionFollowing: 4, verification: null },
    rationale: { text: "Confirmed", citations: ["U1"] },
    strengths: [{ text: " Clear  change ", citations: ["U1"] }], weaknesses: [], promptAdvice: [],
  },
};

test("groups existing scores without mixing judge, rubric, task, behavior or scope", () => {
  const options = [
    { id: "fastMode", value: true }, { id: "fastMode", value: false },
    { id: "serviceTier", value: "priority" }, { id: "contextWindow", value: "1m" },
    { id: "ultracode", value: true }, { id: "effort", value: "high" },
    { id: "effort", value: "low" }, { id: "reasoningEffort", value: "high" },
    { id: "reasoning_effort", value: "medium" }, { id: "thinking", value: true },
    { id: "thinking", value: false }, { id: "thinking_level", value: "high" },
    { id: "agent", value: "plan" }, { id: "mode", value: "architect" },
  ];
  const groups = summarize([
    sample,
    ...options.map(option => ({ ...sample, modelSelection: { ...sample.modelSelection, options: [option] } })),
    { ...sample, evaluatorSelection: { ...sample.evaluatorSelection, model: "other" } },
    { ...sample, scope: "subagent" },
    { ...sample, rubricVersion: "2" },
    { ...sample, verdict: { ...sample.verdict!, taskCategory: "review" } },
  ]);
  expect(groups).toHaveLength(14);
  expect(groups[0]).toMatchObject({
    sampleCount: 6, modelSelection: sample.modelSelection, confidence: "observed",
    strengths: ["Clear change"], meanScores: { taskCompletion: 3, verification: null },
    scoreCounts: { taskCompletion: 6, verification: 0 }, promptChars: { median: 48 },
  });
  expect(groups[1]?.confidence).toBe("provisional");
});

test("puts well supported models first and leaves failed or unscored results out", () => {
  const recent = Array.from({ length: 20 }, (_, i) => ({
    ...sample, modelSelection: { ...sample.modelSelection, model: "new-" + i },
    at: `2026-12-27T00:00:${String(i).padStart(2, "0")}.000Z` as ModelEvaluationRecord["at"],
  }));
  const groups = summarize([...recent, sample, sample,
    { ...sample, status: "failed", verdict: null },
    { ...sample, status: "insufficient_evidence", verdict: { ...sample.verdict!, outcome: "insufficient_evidence" } },
  ]);
  expect(groups).toHaveLength(20);
  expect(groups[0]).toMatchObject({ sampleCount: 2, insufficientEvidenceCount: 1 });
  expect(groups[1]?.modelSelection.model).toBe("new-19");
  expect(groups.at(-1)?.modelSelection.model).toBe("new-1");
});
