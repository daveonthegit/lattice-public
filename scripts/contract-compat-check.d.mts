export function validateAgainstSchema(
  rootSchema: Record<string, unknown>,
  schema: Record<string, unknown>,
  value: unknown,
  loc?: string,
): string[];

export function validateFixturePack(
  schema: Record<string, unknown>,
  fixtures: Record<string, unknown>,
): string[];

export function runNegativeDriftProofs(
  schema: Record<string, unknown>,
): { count: number; failures: string[] };
