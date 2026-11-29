import { foldBrand } from "./catalog";
import { isSecurityFlagged } from "./evidence";
import { canonicalKey, namesIn } from "./text";
import type { EvidenceChunk, Facts } from "./types";

/**
 * Verificación de afirmaciones documentales contra los datos de ventas.
 *
 * Método (ver docs/metodologia_y_referencias.md §6):
 * 1. Detección por reglas de afirmaciones verificables en cada oración de los
 *    documentos (región más afectada, atribución causal cuantificada, señal
 *    operativa por región y recomendación por región).
 * 2. Veredicto determinista de tres clases, como en FEVER / SEM-TAB-FACTS:
 *    soportada, refutada o no verificable con los datos disponibles.
 * 3. El LLM nunca decide el veredicto: solo lo recibe como hecho calculado.
 */

export type Verdict = "soportada" | "refutada" | "no_verificable";

export type ClaimKind =
  | "variacion_reportada"
  | "region_mas_afectada"
  | "atribucion_causal"
  | "senal_operativa"
  | "recomendacion";

export type SourceKind = "reporte" | "consumidor" | "canales" | "otro";

export interface Claim {
  id: string;
  source_id: string;
  source: SourceKind;
  kind: ClaimKind;
  statement: string;
  claimed: string;
  observed: string;
  verdict: Verdict;
  rationale: string;
  calc_ids: string[];
  region: string | null;
  /** Solo en «variacion_reportada». */
  claimed_pct?: number;
  observed_pct?: number;
}

export const SOURCE_LABELS: Record<SourceKind, string> = {
  reporte: "Reporte comercial (PDF)",
  consumidor: "Investigación de consumidor (PDF)",
  canales: "Observaciones de canales (DOCX)",
  otro: "Otro documento",
};

/** El tipo de fuente lo declara quien carga el documento; no se infiere del ID. */
export function sourceOf(chunk: Pick<EvidenceChunk, "source">): SourceKind {
  return chunk.source ?? "otro";
}

const SOURCE_CUES: Array<[SourceKind, RegExp]> = [
  ["reporte", /reporte|informe comercial/i],
  ["consumidor", /consumidor|investigaci[oó]n|entrevista/i],
  ["canales", /observaci[oó]n|canal(es)?\b|punto(s)? de venta|visita/i],
];

/** Fuentes que la pregunta nombra explícitamente; vacío = todas. */
export function sourcesInQuery(query: string): SourceKind[] {
  return SOURCE_CUES.filter(([, cue]) => cue.test(query)).map(([kind]) => kind);
}

export type Theme = "precio" | "disponibilidad" | "formatos" | "promociones";

export const THEME_CUES: Record<Theme, RegExp> = {
  promociones: /promoci|descuento|campa[ñn]a|competen|competidor/i,
  precio: /precio|caro|barat|desembolso|gasto|rinde/i,
  disponibilidad: /faltante|disponib|agotad|inventario|reposici|no encuentro|ausencia/i,
  formatos: /formato|presentaci[oó]n|familiar|individual|pequeñ/i,
};

export const THEMES = Object.keys(THEME_CUES) as Theme[];

const MOST_AFFECTED = /mayor ca[ií]da|m[aá]s afectad[ao]|mayor contracci[oó]n|mayor deterioro/i;
const NEGATED = /\b(no|tampoco|ni)\s+(establece|permite|se puede|determina|demuestra)/i;
const CAUSAL_SHARE = /\b(explica|explican|caus[aó]|causaron|atribu\w*)\b/i;
export interface PercentToken {
  raw: string;
  value: number;
  decimals: number;
  sign: number;
}

function percentNumber(raw: string): string {
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(raw)) return raw.replace(/\./g, "").replace(",", ".");
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw)) return raw.replace(/,/g, "");
  return raw.replace(",", ".");
}

/**
 * Cifras porcentuales en una sola pasada: cada número se consume completo,
 * incluso cuando no va seguido de «%». Así una cadena larga de dígitos no
 * fuerza a reintentar el sufijo desde cada posición (backtracking cuadrático).
 */
const PERCENT_TOKEN_RE = /([+\-−–]?)\s?(\d[\d.,]*)(\s*(?:%|por ciento))?/gi;
export function percentTokens(text: string): PercentToken[] {
  const tokens: PercentToken[] = [];
  for (const match of text.matchAll(PERCENT_TOKEN_RE)) {
    if (!match[3]) continue;
    const raw = percentNumber(match[2]!);
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    tokens.push({
      raw,
      value,
      decimals: raw.split(".")[1]?.length ?? 0,
      sign: /[-−–]/.test(match[1] ?? "") ? -1 : match[1] === "+" ? 1 : 0,
    });
  }
  return tokens;
}
const RECOMMENDATION = /recomienda|evaluar|intervenir|priorizar|activar|campa[ñn]as? t[aá]cticas/i;
const SELF_LIMIT = /no se acompaña|sin (un )?diseño|sin evidencia|no permite/i;
/** El signo puede venir en el verbo: «cayó un 30 %» es −30 %. */
const DECLINE_VERB = /\b(?:cay[oó]|cayeron|baj[oó]|bajaron|disminuy|se contrajo|se redujo|retroced|perdi[oó]|descendi[oó]|la ca[ií]da fue)/i;
const GROWTH_VERB = /\b(?:creci[oó]|crecieron|subi[oó]|subieron|aument|increment)/i;
/** Niega lo que sigue: «No es cierto que Andina haya sido la región con mayor caída». */
const DENIAL = /\bno es (?:cierto|verdad) que\b|\bes falso que\b|\bno (?:fue|ha sido|era)\b/i;
const SPELLED: Record<string, number> = {
  uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
  once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, veinte: 20, treinta: 30, cuarenta: 40,
  cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90, cien: 100,
};
const SPELLED_PERCENT = new RegExp(`\\b(${Object.keys(SPELLED).join("|")})(?: y (${Object.keys(SPELLED).slice(0, 9).join("|")}))? por ciento`, "i");

function reportedPercent(sentence: string): number | null {
  const token = percentTokens(sentence)[0];
  const spelled = token ? null : SPELLED_PERCENT.exec(sentence);
  if (!token && !spelled) return null;
  let value = token
    ? token.sign === 0 ? token.value : token.sign * Math.abs(token.value)
    : SPELLED[spelled![1]!.toLowerCase()]! + (spelled![2] ? SPELLED[spelled![2].toLowerCase()]! : 0);
  if ((!token || token.sign === 0) && DECLINE_VERB.test(sentence) && !GROWTH_VERB.test(sentence)) {
    value = -Math.abs(value);
  }
  return Number.isFinite(value) ? value : null;
}
/** Diferencia máxima, en puntos porcentuales, para aceptar una cifra redondeada. */
export const PCT_TOLERANCE = 1;

const nf0 = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function cop(value: number): string {
  return `${value < 0 ? "−" : ""}$${nf0.format(Math.abs(value))}`;
}

/** Usa el menos tipográfico (−), como cop(). */
function sign(value: number): string {
  return value > 0 ? "+" : value < 0 ? "−" : "";
}

export function pct(value: number | null): string {
  if (value === null) return "n/d";
  return `${sign(value)}${nf2.format(Math.abs(value))} %`;
}

const nf1 = new Intl.NumberFormat("es-CO", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function pct1(value: number | null): string {
  if (value === null) return "n/d";
  return `${sign(value)}${nf1.format(Math.abs(value))} %`;
}

export function num1(value: number): string {
  return nf1.format(value);
}

/** Mismo formato que los KPI de Estadísticas. */
export function millions(value: number): string {
  return `${value < 0 ? "−" : ""}$${nf1.format(Math.abs(value) / 1e6)} M`;
}

export function num2(value: number): string {
  return nf2.format(value);
}

export function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

function regionsIn(sentence: string, regions: string[]): string[] {
  return namesIn(sentence, regions);
}

/**
 * Marca de la que hablan los documentos: la más mencionada del catálogo,
 * derivada del corpus.
 */
export function documentSubjectBrand(chunks: EvidenceChunk[], brands: string[]): string | null {
  const counts = new Map<string, number>();
  for (const chunk of chunks) {
    const text = foldBrand(chunk.text);
    for (const brand of brands) {
      const hits = text.split(foldBrand(brand)).length - 1;
      if (hits > 0) counts.set(brand, (counts.get(brand) ?? 0) + hits);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

function rankOf(facts: Facts, region: string): string {
  const order = facts.ranking.order;
  const position = order.indexOf(region);
  if (position < 0 || order.length < 2) return "sin comparación entre regiones";
  if (position === 0) return `la mayor caída de las ${order.length} regiones`;
  if (position === order.length - 1) return `la mejor variación de las ${order.length} regiones`;
  return `la ${position + 1}.ª mayor caída de ${order.length} regiones`;
}

export function regionPct(facts: Facts, region: string): number | null {
  return facts.byRegion.find((row) => row.key === region)?.pct ?? null;
}

export function extractClaims(chunks: EvidenceChunk[], facts: Facts): Claim[] {
  const regions = facts.byRegion.map((row) => row.key);
  const worst = facts.ranking.worstRegion;
  const tied = facts.ranking.tiedWorst;
  const canRank = regions.length > 1 && worst !== null;
  const claims: Claim[] = [];

  for (const chunk of chunks) {
    if (isSecurityFlagged(chunk)) continue;
    const source = sourceOf(chunk);
    for (const sentence of sentences(chunk.text)) {
      // Una pregunta ("¿Es Centro la región con mayor caída?") no es una afirmación.
      if (/[¿?]/.test(sentence)) continue;
      const named = regionsIn(sentence, regions);
      const region =
        named.length === 1
          ? named[0]!
          : named.length === 0 &&
              /la regi[oó]n/i.test(sentence) &&
              chunk.region &&
              regions.includes(chunk.region)
            ? chunk.region
            : null;
      const push = (claim: Omit<Claim, "id" | "source_id" | "source" | "statement" | "region">) =>
        claims.push({
          id: `C${claims.length + 1}`,
          source_id: chunk.id,
          source,
          statement: sentence,
          region,
          ...claim,
        });

      // Cifra declarada para un canal o formato: se compara con la serie
      // unificada, no con una grafía suelta del documento.
      const value = reportedPercent(sentence);
      const dimensionRow = [...facts.byChannel, ...facts.byPresentation].find((row) =>
        canonicalKey(sentence).includes(canonicalKey(row.key)),
      );
      if (value !== null && dimensionRow && !CAUSAL_SHARE.test(sentence) && !DENIAL.test(sentence)) {
        const observed = dimensionRow.pct;
        if (observed !== null) {
          const ok = Math.abs(value - observed) <= 0.05;
          const isChannel = facts.byChannel.some((row) => row.key === dimensionRow.key);
          push({
            kind: "variacion_reportada",
            claimed: `${dimensionRow.key}: ${pct(value)}`,
            observed: `${dimensionRow.key}: ${pct(observed)}`,
            verdict: ok ? "soportada" : "refutada",
            rationale: ok
              ? "La cifra coincide con la variación del canal o formato unificado."
              : `La cifra difiere ${num2(Math.abs(value - observed))} puntos porcentuales de la variación unificada; puede corresponder a una sola grafía.`,
            calc_ids: [isChannel ? "channel" : "presentation"],
            claimed_pct: value,
            observed_pct: observed,
          });
        }
      }

      // Cifra de la marca filtrada: «Costa» es marca y región a la vez. Si la
      // oración habla de unidades/ventas de esa marca, es un total, no una región.
      const metricWord = /\b(unidades|volumen)\b/i.test(sentence)
        ? "unidades"
        : /\b(ventas netas|ventas|cop|dinero)\b/i.test(sentence)
          ? "venta_neta_cop"
          : null;
      const brandAsRegion =
        metricWord !== null &&
        region !== null &&
        region === facts.filters.brand &&
        !/\bregi[oó]n\b/i.test(sentence);
      if (value !== null && metricWord && (named.length === 0 || brandAsRegion) && !CAUSAL_SHARE.test(sentence) && !DENIAL.test(sentence)) {
        const totals = facts.totals;
        const observed = metricWord === "unidades" ? totals.unitsPct : totals.pct;
        if (observed !== null) {
          const label = metricWord === "unidades" ? "Unidades totales" : "Ventas netas totales";
          push({
            kind: "variacion_reportada",
            claimed: `${label}: ${pct(value)}`,
            observed: `${label}: ${pct(observed)}`,
            verdict: Math.abs(value - observed) <= 0.05 ? "soportada" : "refutada",
            rationale: `La cifra se compara con el total de ${metricWord === "unidades" ? "unidades" : "ventas netas"} de la marca analizada.`,
            calc_ids: ["total"],
            claimed_pct: value,
            observed_pct: observed,
          });
        }
      }

      // Cifra regional declarada por la fuente ("Centro -23 %"): se compara con el Δ%.
      if (value !== null && named.length === 1 && region && !brandAsRegion && !CAUSAL_SHARE.test(sentence) && !DENIAL.test(sentence)) {
        const observed = regionPct(facts, region);
        if (observed !== null) {
          const ok = Math.abs(value - observed) <= PCT_TOLERANCE;
          push({
            kind: "variacion_reportada",
            claimed: `${region}: ${pct(value)}`,
            observed: `${region}: ${pct(observed)} (${rankOf(facts, region)})`,
            verdict: ok ? "soportada" : "refutada",
            rationale: ok
              ? `La cifra coincide con la variación calculada (diferencia de ${PCT_TOLERANCE} punto porcentual o menos, por redondeo).`
              : `La cifra difiere ${num2(Math.abs(value - observed))} puntos porcentuales de la variación calculada.`,
            calc_ids: ["region_pct"],
            claimed_pct: value,
            observed_pct: observed,
          });
        }
      }

      if (MOST_AFFECTED.test(sentence) && !NEGATED.test(sentence) && !DENIAL.test(sentence) && region && canRank) {
        const ok = tied.length > 1 ? tied.includes(region) : region === worst;
        const tiedText = tied.length > 1 ? ` Hay empate con ${tied.filter((item) => item !== region).join(", ")}.` : "";
        push({
          kind: "region_mas_afectada",
          claimed: `${region} es la región con mayor caída`,
          observed: ok
            ? `${region} es la región con mayor caída (${pct(regionPct(facts, region))}).${tiedText}`
            : `La mayor caída es de ${worst} (${pct(regionPct(facts, worst!))}); ${region} registra ${pct(regionPct(facts, region))} (${rankOf(facts, region)}).`,
          verdict: ok ? "soportada" : "refutada",
          rationale: ok
            ? "El orden de las regiones según su variación coincide con la afirmación."
            : "El orden de las regiones según su variación contradice la afirmación.",
          calc_ids: ["region_pct", "decline_share"],
        });
        continue;
      }

      if (CAUSAL_SHARE.test(sentence) && percentTokens(sentence).length > 0) {
        const selfLimited = SELF_LIMIT.test(chunk.text);
        push({
          kind: "atribucion_causal",
          claimed: sentence,
          observed: `Las ventas totales variaron ${pct(facts.totals.pct)}; los datos de ventas no tienen una variable que mida el factor ni un grupo de comparación.`,
          verdict: "no_verificable",
          rationale:
            "Atribuir un porcentaje de la caída a un factor exige un diseño causal (línea base, control o experimento); con datos observacionales solo se puede hablar de asociación." +
            (selfLimited ? " La propia fuente reconoce que el cálculo no tiene ese respaldo." : ""),
          calc_ids: ["total"],
        });
        continue;
      }

      if (region && canRank && source === "reporte" && RECOMMENDATION.test(sentence)) {
        const ok = region === worst;
        push({
          kind: "recomendacion",
          claimed: sentence,
          observed: `${region}: ${pct(regionPct(facts, region))} (${rankOf(facts, region)}); mayor caída en ${worst}.`,
          verdict: "no_verificable",
          rationale: ok
            ? "Es una recomendación, no un hecho; es coherente con la región de mayor caída."
            : `Es una recomendación, no un hecho; prioriza ${region}, que no es la región de mayor caída según los datos.`,
          calc_ids: ["region_pct"],
        });
        continue;
      }

      if (region && canRank && source === "reporte" && THEME_CUES.disponibilidad.test(sentence)) {
        push({
          kind: "senal_operativa",
          claimed: sentence,
          observed: `${region}: ${pct(regionPct(facts, region))} (${rankOf(facts, region)}). El CSV no registra inventarios ni faltantes.`,
          verdict: "no_verificable",
          rationale:
            region === worst
              ? "No se puede medir con ventas, pero coincide espacialmente con la región de mayor caída."
              : "No se puede medir con ventas y no coincide con la región de mayor caída.",
          calc_ids: ["region_pct"],
        });
      }
    }
  }
  return claims;
}

/** Afinidad léxica con la pregunta, para contrastar la afirmación citada y no otra. */
function claimedNumbers(text: string): number[] {
  return [...text.matchAll(/[+\-−–]?\s?\d+(?:[.,]\d+)?\s*(?:%|por ciento)/gi)]
    .map((match) => Number(match[0].replace(/[^\d.,]/g, "").replace(",", ".")))
    .filter(Number.isFinite);
}

function relevance(claim: Claim, query: string): number {
  const folded = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const text = folded(`${claim.statement} ${claim.claimed}`);
  const words = folded(query).match(/[\w-]+/g) ?? [];
  let score = 0;
  for (const word of words) if (word.length > 3 && text.includes(word)) score += 2;
  for (const number of claimedNumbers(query)) {
    if (claimedNumbers(text).some((value) => Math.abs(value - number) < 0.05)) score += 8;
  }
  return score;
}

export function rankClaimsForQuery(claims: Claim[], query: string): Claim[] {
  return claims
    .map((claim, index) => ({ claim, index, score: relevance(claim, query) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((item) => item.claim);
}

export interface CausalCriterion {
  criterion: string;
  status: "a_favor" | "en_contra" | "sin_datos";
  detail: string;
  evidence_ids: string[];
  calc_ids: string[];
}

export interface CausalAssessment {
  factor: Theme | null;
  factor_label: string;
  conclusion: string;
  criteria: CausalCriterion[];
}

const FACTOR_LABEL: Record<Theme, string> = {
  promociones: "las promociones de la competencia",
  precio: "el precio",
  disponibilidad: "los faltantes de producto",
  formatos: "el cambio de formato o presentación",
};

const HEDGED_SOURCE =
  /no concluyente|no s[eé] si|no permite|sin evidencia|no se verific|no sustituyen|no se acompaña/i;

export function detectFactor(query: string): Theme | null {
  return THEMES.find((theme) => THEME_CUES[theme].test(query)) ?? null;
}

function chunkMonths(chunk: EvidenceChunk): string[] {
  return [...chunk.text.matchAll(/\b(20\d{2}-\d{2})-\d{2}\b/g)].map((match) => match[1]!);
}

/**
 * Evaluación causal inspirada en los "aspectos de asociación" de Bradford
 * Hill (1965): no es un checklist que pruebe causalidad, sino una forma
 * explícita de mostrar qué falta para poder afirmarla.
 */
export function assessCausality(
  factor: Theme | null,
  facts: Facts,
  chunks: EvidenceChunk[],
  claims: Claim[],
): CausalAssessment {
  const label = factor ? FACTOR_LABEL[factor] : "el factor mencionado";
  const safe = chunks.filter((chunk) => !isSecurityFlagged(chunk));
  const related = factor
    ? safe.filter((chunk) => sourceOf(chunk) !== "otro" && THEME_CUES[factor].test(chunk.text))
    : [];
  const criteria: CausalCriterion[] = [];
  const t2Months = new Set(facts.months.filter((month) => month > facts.quarter_split));

  if (factor === "precio") {
    criteria.push({
      criterion: "Medición en los datos",
      status: Math.abs(facts.totals.pricePct) < 1 ? "en_contra" : "a_favor",
      detail: `El precio promedio por unidad varió ${pct(facts.totals.pricePct)} mientras las ventas variaron ${pct(facts.totals.pct)}. El CSV no tiene precios de la competencia.`,
      evidence_ids: [],
      calc_ids: ["total"],
    });
  } else if (factor === "formatos") {
    const rows = facts.byPresentation.map((row) => `${row.key} ${pct(row.pct)}`).join(", ");
    criteria.push({
      criterion: "Medición en los datos",
      status: "sin_datos",
      detail: `Variación por presentación: ${rows}. Una diferencia pequeña entre formatos no indica un efecto específico.`,
      evidence_ids: [],
      calc_ids: ["presentation"],
    });
  } else {
    criteria.push({
      criterion: "Medición en los datos",
      status: "sin_datos",
      detail: `Los datos de ventas no tienen una variable que mida ${label}; no se puede estimar su asociación con las ventas.`,
      evidence_ids: [],
      calc_ids: [],
    });
  }

  const datedChunks = related.filter((chunk) => chunkMonths(chunk).length > 0);
  const dated = datedChunks.flatMap(chunkMonths);
  const onlyAfter = dated.length > 0 && dated.every((month) => t2Months.has(month));
  criteria.push({
    criterion: "Temporalidad (antes / después)",
    status: "sin_datos",
    detail:
      dated.length === 0
        ? "Las fuentes no fechan las observaciones; no se puede ordenar exposición y efecto."
        : onlyAfter
          ? "Las observaciones fechadas son todas del segundo trimestre: no hay línea base del primero para comparar."
          : "Hay observaciones fechadas en ambos trimestres, pero sin medición sistemática.",
    evidence_ids: datedChunks.map((chunk) => chunk.id).slice(0, 4),
    calc_ids: [],
  });

  const sources = [...new Set(related.map(sourceOf))];
  const hedged = related.filter((chunk) => HEDGED_SOURCE.test(chunk.text));
  criteria.push({
    criterion: "Consistencia entre fuentes",
    status: sources.length >= 2 ? "a_favor" : "sin_datos",
    detail:
      related.length === 0
        ? "Ninguna fuente documental menciona el factor."
        : `Mencionado en ${sources.length} tipo(s) de fuente (${sources.map((source) => SOURCE_LABELS[source]).join("; ")}); ${hedged.length} fragmento(s) lo califican como no concluyente.`,
    evidence_ids: related.map((chunk) => chunk.id).slice(0, 6),
    calc_ids: [],
  });

  const worst = facts.ranking.worstRegion;
  const tied = facts.ranking.tiedWorst;
  const regions = [
    ...new Set(related.map((chunk) => chunk.region).filter((region): region is string => Boolean(region))),
  ].filter((region) => facts.byRegion.some((row) => row.key === region));
  if (worst && facts.byRegion.length > 1) {
    const growing = regions.filter((region) => (regionPct(facts, region) ?? 0) >= 0);
    criteria.push({
      criterion: "Coherencia espacial",
      status:
        regions.length === 0
          ? "sin_datos"
          : (tied.length > 1 ? tied.some((item) => regions.includes(item)) : regions.includes(worst)) && growing.length === 0 && regions.length === 1
            ? "a_favor"
            : "en_contra",
      detail:
        regions.length === 0
          ? "Las menciones no están asociadas a regiones."
          : `Observado en: ${regions.map((region) => `${region} (${pct(regionPct(facts, region))})`).join(", ")}. La mayor caída es ${worst}.` +
            (regions.length > 1 ? " El factor aparece también en regiones con caídas menores, por lo que no distingue dónde cae más." : "") +
            (growing.length > 0 ? ` En ${growing.join(", ")} se observó el factor y las ventas crecieron.` : ""),
      evidence_ids: [],
      calc_ids: ["region_pct"],
    });
  }

  criteria.push({
    criterion: "Diseño causal o grupo de control",
    status: facts.design_flag ? "a_favor" : "en_contra",
    detail: "No hay experimento, grupo de control ni serie antes/después controlada en los insumos.",
    evidence_ids: safe
      .filter((chunk) => /grupo de control|antes\/despu[eé]s|diseño experimental/i.test(chunk.text))
      .map((chunk) => chunk.id)
      .slice(0, 3),
    calc_ids: [],
  });

  const attributions = claims.filter(
    (claim) =>
      claim.kind === "atribucion_causal" && (!factor || THEME_CUES[factor].test(claim.statement)),
  );
  if (attributions.length > 0) {
    criteria.push({
      criterion: "Cuantificación declarada por la fuente",
      status: "en_contra",
      detail: `${[...new Set(attributions.map((claim) => claim.source_id))].join(", ")} atribuye un porcentaje de la caída sin un método verificable.`,
      evidence_ids: [...new Set(attributions.map((claim) => claim.source_id))],
      calc_ids: [],
    });
  }

  const alternatives = THEMES.filter((theme) => theme !== factor).filter((theme) =>
    safe.some((chunk) => tied.includes(chunk.region ?? "") && THEME_CUES[theme].test(chunk.text)),
  );
  if (worst && alternatives.length > 0) {
    criteria.push({
      criterion: "Explicaciones alternativas",
      status: "en_contra",
      detail: `En ${worst} también hay evidencia sobre: ${alternatives.join(", ")}. Sin aislarlas no se puede atribuir la caída a un solo factor.`,
      evidence_ids: safe
        .filter(
          (chunk) => tied.includes(chunk.region ?? "") && alternatives.some((theme) => THEME_CUES[theme].test(chunk.text)),
        )
        .map((chunk) => chunk.id)
        .slice(0, 4),
      calc_ids: [],
    });
  }

  const conclusion = facts.design_flag
    ? "Hay un diseño causal declarado; revisar los criterios antes de concluir."
    : `No se puede afirmar que ${label} ${/^(las|los) /.test(label) ? "causaron" : "causó"} la caída. ` +
      (related.length > 0
        ? "Las fuentes lo mencionan, pero no hay medición en los datos, línea base ni grupo de control: es una hipótesis de asociación, no un hecho comprobado."
        : "Las fuentes no aportan evidencia sobre ese factor.");

  return { factor, factor_label: label, conclusion, criteria };
}

export interface TriangulationRow {
  theme: Theme;
  sources: Record<SourceKind, string[]>;
  regions: Array<{ region: string; pct: number | null }>;
  data_signal: string;
  calc_ids: string[];
  reading: "convergente" | "parcial" | "solo_una_fuente" | "sin_evidencia";
}

/**
 * Matriz de convergencia por tema (O'Cathain, Murphy y Nicholl, 2010): qué
 * dice cada fuente y qué muestran los datos. Convergencia = asociación, no
 * causalidad.
 */
/** `facts` sin filtro de región (ranking y parte de la caída); `scope` con el filtro de la pregunta. */
export function triangulate(facts: Facts, chunks: EvidenceChunk[], scope: Facts = facts): TriangulationRow[] {
  const safe = chunks.filter((chunk) => !isSecurityFlagged(chunk));
  const worst = facts.ranking.worstRegion;
  const tied = facts.ranking.tiedWorst;
  // Prioridad: región más afectada primero y, dentro de ella, los fragmentos
  // más extensos (síntesis) antes que registros puntuales.
  return THEMES.map((theme) => {
    const related = safe
      .filter((chunk) => sourceOf(chunk) !== "otro" && THEME_CUES[theme].test(chunk.text))
      .sort(
        (a, b) =>
          Number(tied.includes(b.region ?? "")) - Number(tied.includes(a.region ?? "")) ||
          b.text.length - a.text.length ||
          a.id.localeCompare(b.id),
      );
    const sources: Record<SourceKind, string[]> = { reporte: [], consumidor: [], canales: [], otro: [] };
    for (const chunk of related) sources[sourceOf(chunk)].push(chunk.id);
    const regions = [
      ...new Set(related.map((chunk) => chunk.region).filter((region): region is string => Boolean(region))),
    ]
      .filter((region) => facts.byRegion.some((row) => row.key === region))
      .map((region) => ({ region, pct: regionPct(facts, region) }))
      .sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0));

    let dataSignal: string;
    let calcIds: string[];
    if (theme === "precio") {
      dataSignal = `Precio promedio por unidad ${pct(scope.totals.pricePct)}; unidades ${pct(scope.totals.unitsPct)}. La caída viene de vender menos unidades, no del precio propio; no hay precios de la competencia en los datos.`;
      calcIds = ["total", "decomposition"];
    } else if (theme === "formatos") {
      dataSignal = `Por presentación: ${scope.byPresentation.map((row) => `${row.key} ${pct(row.pct)}`).join(", ")}.`;
      calcIds = ["presentation"];
    } else if (theme === "disponibilidad") {
      const share = worst ? facts.byRegion.find((row) => row.key === worst)?.shareOfDecline : undefined;
      const tiedShare = tied.length > 1
        ? tied.reduce((sum, key) => sum + (facts.byRegion.find((row) => row.key === key)?.shareOfDecline ?? 0), 0)
        : share;
      const traditional = scope.byChannel.find((row) => row.key === "Tradicional");
      dataSignal =
        "Los datos de ventas no miden inventario." +
        (worst && tiedShare !== undefined && facts.byRegion.length > 1 ? ` ${tied.join(" y ")} concentra(n) el ${num2(tiedShare)} % de la caída total.` : "") +
        (traditional ? ` Canal tradicional ${pct(traditional.pct)}.` : "");
      calcIds = ["decline_share", "channel"];
    } else {
      dataSignal = "Los datos de ventas no tienen variables de promociones propias ni de la competencia.";
      calcIds = [];
    }

    const kinds = (Object.keys(sources) as SourceKind[]).filter((kind) => sources[kind].length > 0);
    // Convergente solo si al menos dos tipos de fuente lo reportan en la región
    // de mayor caída: coincidir "en algún lugar" no discrimina entre temas.
    const kindsInWorst = new Set(related.filter((chunk) => tied.includes(chunk.region ?? "")).map(sourceOf));
    const reading: TriangulationRow["reading"] =
      kinds.length === 0
        ? "sin_evidencia"
        : kinds.length === 1
          ? "solo_una_fuente"
          : kindsInWorst.size >= 2
            ? "convergente"
            : "parcial";
    return { theme, sources, regions, data_signal: dataSignal, calc_ids: calcIds, reading };
  });
}
