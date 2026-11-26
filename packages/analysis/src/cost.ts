// "$0.123", or "not reported by provider" when the CLI gives no cost (Codex
// does not). Callers prefix it with "cost ".
export function formatCost(costUsd: number | null, digits = 3): string {
  return costUsd === null ? 'not reported by provider' : `$${costUsd.toFixed(digits)}`;
}

// Sum of two costs; unknown if either is unknown.
export function addCost(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : a + b;
}
