export function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function isByte(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function errorMessage(error: unknown, fallback = "An unexpected error occurred."): string {
  return error instanceof Error ? error.message || fallback : fallback;
}
