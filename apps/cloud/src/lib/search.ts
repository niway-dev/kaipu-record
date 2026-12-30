/**
 * The router's search params as plain strings. TanStack Router's default turns `?port=1e4` into the
 * number 10000 and `?state=12345678` into a number, so a value could pass a check as something
 * other than what the URL says.
 */
export function parseSearch(search: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(search));
}

export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}
