import { expect, test } from "@rstest/core";
import { describeCompaction, formatCost, formatPercentage, formatTokens } from "./meter.ts";
import { textFor } from "./text.ts";

const usage = {
  usedTokens: 250_000,
  maxTokens: 1_000_000,
  usedPercentage: 25,
  totalProcessedTokens: null,
  compactsAutomatically: true,
  autoCompactThreshold: null,
  cost: null,
};

test("shortens token counts in the reader's number format", () => {
  expect([950, 9_460, 250_000, 999_600, 1_240_000].map((n) => formatTokens(n, "en"))).toEqual([
    "950", "9.5k", "250k", "1m", "1.2m",
  ]);
  expect(formatTokens(9_460, "de")).toBe("9,5k");
});

test("shows a percentage only when the provider names a limit", () => {
  expect(formatPercentage(usage)).toBe("25%");
  expect(formatPercentage({ ...usage, usedPercentage: 4.26 })).toBe("4.3%");
  expect(formatPercentage({ ...usage, maxTokens: null })).toBeNull();
});

test("keeps costs below a cent visible", () => {
  expect(formatCost({ amount: 1.5, currency: "USD" })).toBe("USD 1.50");
  expect(formatCost({ amount: 0.0042, currency: "USD" })).toBe("USD 0.0042");
});

test("says when the context compacts, in the reader's language", () => {
  const text = textFor("en");
  expect(describeCompaction(usage, "Opus", text, "en")).toBe(
    "Context for Opus compacts automatically when needed.",
  );
  expect(describeCompaction({ ...usage, autoCompactThreshold: 180_000 }, "Opus", text, "en")).toBe(
    "Compacts automatically at about 180,000 tokens.",
  );
  expect(describeCompaction({ ...usage, compactsAutomatically: false }, "Opus", text, "en")).toBeNull();
  expect(textFor("de").title).not.toBe(text.title);
  expect(textFor("xx")).toBe(text);
});
