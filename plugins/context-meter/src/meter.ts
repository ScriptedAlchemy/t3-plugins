import type { ComposerContextWindow } from "t3_api/ui";
import { fill, type Text } from "./text.ts";

const number = (value: number, locale: string) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false }).format(value);

/** 950, 9.5k, 250k or 1.2m. */
export function formatTokens(value: number, locale: string) {
  if (value < 1_000) return number(Math.round(value), locale);
  if (value < 10_000) return number(Math.round(value / 100) / 10, locale) + "k";
  if (value < 999_500) return number(Math.round(value / 1_000), locale) + "k";
  return number(Math.round(value / 100_000) / 10, locale) + "m";
}

/** Null without a limit to compare with. */
export function formatPercentage({ maxTokens, usedPercentage }: ComposerContextWindow) {
  if (maxTokens === null || usedPercentage === null) return null;
  return (usedPercentage < 10 ? usedPercentage.toFixed(1).replace(/\.0$/, "") : Math.round(usedPercentage)) + "%";
}

export function formatCost({ amount, currency }: NonNullable<ComposerContextWindow["cost"]>) {
  return `${currency} ${amount.toFixed(amount !== 0 && Math.abs(amount) < 0.01 ? 4 : 2)}`;
}

export function describeCompaction(
  { compactsAutomatically, autoCompactThreshold }: ComposerContextWindow,
  model: string | undefined,
  text: Text,
  locale: string,
) {
  if (!compactsAutomatically) return null;
  if (autoCompactThreshold !== null && autoCompactThreshold > 0)
    return fill(text.compactsAt, { tokens: autoCompactThreshold.toLocaleString(locale) });
  return model ? fill(text.compactsModel, { model }) : text.compacts;
}
