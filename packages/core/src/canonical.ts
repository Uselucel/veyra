/**
 * Canonical form for signing: keys sorted at every level, no whitespace,
 * numbers as JSON numbers, the signature field left out. Same idea as RFC 8785
 * for the subset of JSON the schema allows (strings, safe integers, objects).
 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new TypeError("canonical form allows safe integers only");
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(",")}}`;
  }
  throw new TypeError(`cannot canonicalize ${typeof value}`);
}

export function signingPayload(result: Record<string, unknown>): string {
  const { signature: _ignored, ...rest } = result;
  return canonicalize(rest);
}
