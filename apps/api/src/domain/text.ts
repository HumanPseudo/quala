/** Caracteres que se usan para romper palabras («Centro\u200b-Oriente») o ocultarlas. */
export const INVISIBLE_CHARS = /[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/g;

export function normalizeKey(value: string): string {
  return value
    .replace(INVISIBLE_CHARS, "")
    .normalize("NFKC")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .trim();
}

/** Sin tildes ni mayúsculas: «Caríbe », «CARIBE» y «caribe» tienen la misma clave. */
export function foldText(value: string): string {
  return normalizeKey(value).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Variantes tipográficas de una misma categoría: «Los Llanos» → «Llanos», «ecommerce» → «e-commerce». */
export function canonicalKey(value: string): string {
  let key = foldText(value).replace(/[\s-]+/g, "-").replace(/^-|-$/g, "");
  key = key.replace(/^los-/, "");
  key = key.replace(/\b(e-?commerce|comercio-electronico)\b/g, "e-commerce");
  return key;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Posición de `name` en `text`, o -1. `\b` no sirve: en JavaScript no reconoce
 * letras con tilde («Bogotá») y los paréntesis romperían la expresión. Tampoco
 * cuenta un nombre seguido de «de» + nombre propio: «Valle de Aburrá» no es Valle.
 */
export function mentionIndex(text: string, name: string): number {
  const original = normalizeKey(text).normalize("NFC");
  const folded = foldText(original);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(foldText(name))}(?![\\p{L}\\p{N}])`, "gu");
  for (const match of folded.matchAll(pattern)) {
    const after = original.slice(match.index + match[0].length);
    if (/^\s+del?\s+\p{Lu}/u.test(after)) continue;
    return match.index;
  }
  return -1;
}

export function namesIn(text: string, names: string[]): string[] {
  return names.filter((name) => mentionIndex(text, name) >= 0);
}

/**
 * Nombres citados literalmente, sin plegar tildes: «Peña» y «Pena» se cuentan
 * como dos marcas aunque difieran solo en la tilde.
 */
export function exactNamesIn(text: string, names: string[]): string[] {
  const original = normalizeKey(text).normalize("NFC");
  return names.filter((name) => {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(normalizeKey(name))}(?![\\p{L}\\p{N}])`, "iu");
    return pattern.test(original);
  });
}

/**
 * Clave de marca para un CSV concreto. Por defecto se pliegan tildes y casos;
 * solo se conserva la tilde cuando el mismo dataset trae las dos grafías como
 * marcas independientes («Peña» y «Pena», ambas con inicial mayúscula).
 * «montana» en minúsculas sigue siendo variante de «Montaña».
 */
export function brandKeyFor(values: string[]): (value: string) => string {
  const normalized = values.map((value) => normalizeKey(value)).filter(Boolean);
  const titled = (value: string) => /^\p{Lu}\p{Ll}/u.test(value);
  const plainTitled = new Set(
    normalized
      .filter((value) => titled(value) && value.toLowerCase() === foldText(value))
      .map((value) => foldText(value)),
  );
  const sensitive = new Set(
    normalized
      .filter((value) => titled(value) && value.toLowerCase() !== foldText(value) && plainTitled.has(foldText(value)))
      .map((value) => foldText(value)),
  );
  return (value: string) => {
    const folded = foldText(value);
    return sensitive.has(folded) ? normalizeKey(value).toLowerCase() : folded;
  };
}

/** Forma canónica por clave: variante más frecuente; desempatan mayúscula inicial y orden alfabético. */
export function canonicalForms(
  values: string[],
  keyOf: (value: string) => string = canonicalKey,
): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const raw of values) {
    const value = raw.trim();
    if (!value) continue;
    const key = keyOf(value);
    const variants = counts.get(key) ?? new Map<string, number>();
    variants.set(value, (variants.get(value) ?? 0) + 1);
    counts.set(key, variants);
  }
  const titled = (v: string) => Number(/^\p{Lu}/u.test(v) && v !== v.toUpperCase());
  const out = new Map<string, string>();
  for (const [key, variants] of counts) {
    const best = [...variants.entries()].sort(
      (a, b) => b[1] - a[1] || titled(b[0]) - titled(a[0]) || a[0].localeCompare(b[0], "es"),
    )[0]![0];
    out.set(key, best);
  }
  return out;
}
