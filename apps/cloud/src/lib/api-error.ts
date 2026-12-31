/** The HTTP status an API failure carries, or null for a network or parsing failure. */
export function statusOf(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status: unknown }).status;
    return typeof status === "number" ? status : null;
  }
  return null;
}

/** Retry once, and only what asking again can change: not a 4xx answer. */
export function retryTransient(count: number, error: unknown): boolean {
  const status = statusOf(error);
  return count < 1 && (status === null || status >= 500);
}

/** An empty or malformed answer is a fault, never an empty result. */
export function dataOf<T>(response: { data: T | null; error?: { message: string } | null }): T {
  if (response.data === null || response.data === undefined) {
    throw new Error(response.error?.message ?? "Empty answer");
  }
  return response.data;
}
