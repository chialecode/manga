/** Read only own JSON properties. Signed mappings can follow a renamed field or a new response envelope. */
export function mapSiteResponse(raw: unknown, fields?: Record<string, string[]>): unknown {
  if (!fields || !raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const mapped: Record<string, unknown> = { ...raw };
  for (const [target, path] of Object.entries(fields)) {
    let value: unknown = raw;
    for (const name of path) {
      if (!value || typeof value !== "object" || !Object.hasOwn(value, name)) {
        value = undefined;
        break;
      }
      value = (value as Record<string, unknown>)[name];
    }
    mapped[target] = value;
  }
  return mapped;
}
