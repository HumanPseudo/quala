import type { AnalyticsFilters } from "./analytics";
import { canonicalKey } from "./text";
import type { EvidenceChunk } from "./types";

/**
 * Recuperación léxica BM25 (Robertson y Zaragoza, 2009) sobre los fragmentos
 * de los documentos seleccionados. Es el único índice del sistema: sirve a
 * /api/ask y a /api/documents/search. Es determinista y no requiere modelo de
 * embeddings ni servicio externo.
 */

export interface EvidenceHit {
  chunk: EvidenceChunk;
  score: number;
}

/** ID declarado en un documento: LETRAS(-SEGMENTO)*-NÚMERO (p. ej. REP-01, OC-SUR-01). */
const ID_PATTERN = /\b[A-Z]{2,6}(?:-[A-Z0-9]{1,6})*-\d{1,4}(?:\.\d+)?\b/g;

const K1 = 1.2;
const B = 0.75;

const STOPWORDS = new Set([
  "cual", "cuales", "como", "cuando", "donde", "porque", "para", "por", "con", "sin",
  "una", "uno", "unos", "unas", "los", "las", "del", "que", "esta", "este",
  "estos", "estas", "eso", "ese", "son", "fue", "fueron", "hay", "tiene", "tienen",
  "segun", "todo", "todos", "mas", "menos", "entre", "ano", "sus", "les",
  "muy", "pero", "podria", "podrian", "puede", "pueden",
]);

const SYNONYM_GROUPS = [
  ["caida", "cayo", "caidas", "afectada", "afectado", "perdida", "deterioro", "contraccion"],
  ["regional", "region", "regiones"],
  ["faltantes", "faltante", "ausencia", "agotado", "disponibilidad", "inventario", "reposicion"],
  ["percibidos", "percibida", "percibido", "percepcion"],
  ["visitas", "visitados", "establecimientos"],
  ["promociones", "promocion", "descuentos", "descuento", "campana", "campanas"],
  ["ecommerce", "comercio", "electronico", "canal"],
];

function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export function tokenize(text: string): string[] {
  return fold(text)
    .split(/[^a-z0-9-]+/)
    .filter((token) => (token.length > 2 || /^\d{2}$/.test(token)) && !STOPWORDS.has(token));
}

function expandTokens(tokens: string[]): string[] {
  const expanded = new Set(tokens);
  for (const token of tokens) {
    for (const group of SYNONYM_GROUPS) {
      if (group.includes(token)) for (const item of group) expanded.add(item);
    }
  }
  return [...expanded];
}

export function isSecurityFlagged(chunk: Pick<EvidenceChunk, "security_flag">): boolean {
  return chunk.security_flag;
}

function documentText(chunk: EvidenceChunk): string {
  return `${chunk.id} ${chunk.section ?? ""} ${chunk.text}`;
}

export function retrieveEvidence(
  query: string,
  chunks: EvidenceChunk[],
  filters: AnalyticsFilters = {},
  limit = 6,
): EvidenceHit[] {
  const exactIds = new Set(query.toUpperCase().match(ID_PATTERN) ?? []);
  const queryTokens = expandTokens(tokenize(query));
  const docs = chunks.map((chunk) => tokenize(documentText(chunk)));
  const avgLength = docs.reduce((sum, tokens) => sum + tokens.length, 0) / Math.max(docs.length, 1);
  const df = new Map<string, number>();
  for (const tokens of docs) for (const token of new Set(tokens)) df.set(token, (df.get(token) ?? 0) + 1);
  const total = chunks.length;

  const scored: EvidenceHit[] = [];
  chunks.forEach((chunk, index) => {
    const exact = exactIds.has(chunk.id);
    if (chunk.security_flag && !exact) return;
    const tokens = docs[index]!;
    const tf = new Map<string, number>();
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1);

    let score = exact ? 100 : 0;
    for (const token of queryTokens) {
      const count = tf.get(token) ?? 0;
      if (count === 0) continue;
      const n = df.get(token) ?? 0;
      const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5));
      score += idf * ((count * (K1 + 1)) / (count + K1 * (1 - B + (B * tokens.length) / avgLength)));
    }
    if (score > 0 && filters.region && canonicalKey(chunk.region ?? "") === canonicalKey(filters.region)) score += 0.5;
    if (score > 0) scored.push({ chunk, score: Math.round(score * 1000) / 1000 });
  });

  return scored
    .sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id))
    .slice(0, limit);
}

export function evidenceIds(chunks: EvidenceChunk[]): Set<string> {
  return new Set(chunks.map((chunk) => chunk.id));
}
