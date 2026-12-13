/**
 * Local token estimate: characters / 4. It is an estimate and must be labeled as one wherever shown.
 * A model tokenizer can replace it later without changing callers.
 */
export const TOKEN_ESTIMATE_METHOD = 'chars/4 estimate';

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Greedy packing in priority order: take each item that still fits in the budget. */
export function packWithinBudget<T>(items: T[], budgetTokens: number, textOf: (item: T) => string): { included: T[]; excluded: T[]; tokens: number } {
  const included: T[] = [];
  const excluded: T[] = [];
  let tokens = 0;
  for (const item of items) {
    const t = estimateTokens(textOf(item));
    if (tokens + t <= budgetTokens) {
      included.push(item);
      tokens += t;
    } else {
      excluded.push(item);
    }
  }
  return { included, excluded, tokens };
}
