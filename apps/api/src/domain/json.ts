export function parseJsonObject(text: string): unknown {
  const withoutFences = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const start = withoutFences.indexOf("{");
  const end = withoutFences.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new Error("El modelo no devolvió un objeto JSON");
  }
  return JSON.parse(withoutFences.slice(start, end + 1));
}
