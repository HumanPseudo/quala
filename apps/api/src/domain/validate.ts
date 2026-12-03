import type { AnswerDraft, CitedText, DroppedSentence } from "./answer_schema";
import type { Claim } from "./claims";
import { percentTokens, sentences, sourcesInQuery } from "./claims";
import type { EvidenceHit } from "./evidence";
import { evidenceIds, isSecurityFlagged } from "./evidence";
import { namesIn } from "./text";
import type { Facts } from "./types";

/**
 * Verificación en dos capas:
 * 1. `groundText` revisa la prosa del LLM oración por oración y descarta solo
 *    las oraciones no fundamentadas (cifra ajena, causalidad sin diseño,
 *    región contradictoria o atribución falsa a una fuente). Es una revisión
 *    post-hoc determinista inspirada en RARR (Gao et al., 2023): se conserva lo
 *    atribuible y cada descarte queda registrado con su motivo.
 * 2. `validateAnswer` comprueba la estructura final; si falla, se abstiene.
 */

export interface ValidationResult {
  ok: boolean;
  reasons: string[];
  securityFlags: string[];
}

const STRUCTURAL_NUMBERS = new Set(["0", "1", "2", "3", "4", "5", "6", "12", "100", "2026"]);

export const CAUSAL_PATTERN =
  /\b(causa|causan|causaron|caus[oó]|explica|explican|explic[oó]|debido a|se deben?(?: \w+)? a|provoc\w*|origin[oó]|contribuy\w*|contribuir)(?=[\s,;:.]|$)/i;
const HEDGE_PATTERN =
  /\b(no|podr[ií]a|podr[ií]an|posible|posiblemente|hip[oó]tesis|indicio|compatible|sin|contradice|no se puede|no demuestra|no prueba|no permite|afirma|atribuye|estima|sostiene)(?=[\s,;:.]|$)/i;
const REGION_ASSERTION =
  /mayor ca[ií]da|m[aá]s afectad[ao]|se concentra|concentra|m[aá]s cay[oó]|peor desempeño|peor le fue|peor resultado|m[aá]s golpead[ao]|m[aá]s perdi[oó]|m[aá]s baj[oó]/i;
const CONTRAST_MARKER =
  /contradice|contradicci[oó]n|refuta|discrepa|no coincide|no concuerda|afirma|considera|sostiene|señala|según|pero los datos|mientras que los datos/i;
/** Calificativos de magnitud: el código no calcula «leve» ni «fuerte», así que no pueden afirmarse. */
const MAGNITUDE_WORD =
  /\b(leve|levemente|ligeras?|moderad[oa]s?|fuert[ea]s?|fuertemente|severas?|graves?|pronunciad[oa]s?|dr[aá]stic[oa]s?|marcad[oa]s?|profund[oa]s?|suaves?|notables?|significativ[oa]s?)\b/i;
const CHANGE_NOUN =
  /\b(descenso|ca[ií]da|baja|disminuci[oó]n|aumento|incremento|crecimiento|alza|retroceso|reducci[oó]n|variaci[oó]n)\b/i;

export function normalizeNumberToken(raw: string): string | null {
  let token = raw.trim().replace(/^[−–]/, "-");
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(token)) {
    token = token.replace(/\./g, "").replace(",", ".");
  } else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(token)) {
    token = token.replace(/,/g, "");
  } else {
    token = token.replace(",", ".");
  }
  const value = Number(token);
  return Number.isFinite(value) ? String(Math.abs(value)) : null;
}

const NUMBER_RE = /[−–-]?\d[\d.,]*\d|\d/g;

export function numbersIn(text: string, allowed: Set<string>): string[] {
  const invalid: string[] = [];
  for (const match of text.replace(/\[F\d+\]/g, "").matchAll(NUMBER_RE)) {
    const normalized = normalizeNumberToken(match[0]);
    if (normalized && !allowed.has(normalized)) invalid.push(match[0]);
  }
  return invalid;
}

export function collectNumbers(value: unknown, sink: Set<string> = new Set(STRUCTURAL_NUMBERS)): Set<string> {
  if (typeof value === "number" && Number.isFinite(value)) {
    sink.add(String(Math.abs(value)));
    sink.add(String(Math.abs(Math.round(value * 100) / 100)));
  } else if (typeof value === "string") {
    for (const match of value.matchAll(NUMBER_RE)) {
      const normalized = normalizeNumberToken(match[0]);
      if (normalized) sink.add(normalized);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collectNumbers(item, sink);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectNumbers(item, sink);
  }
  return sink;
}

export interface GroundingContext {
  allowedNumbers: Set<string>;
  regions: string[];
  worstRegion: string | null;
  claims: Claim[];
  findingIds: Set<string>;
  /** Variaciones calculadas por el sistema, con signo. Sin ellas no se revisan los «%». */
  percents?: number[];
  /** Partes de un total («concentra el 73 %»): no valen como variación. */
  sharePercents?: number[];
  regionPercents?: Map<string, { changes: number[]; shares: number[] }>;
  /** Porcentajes de documentos: valen si la frase los atribuye o contrasta. */
  evidencePercents?: number[];
  /** Frases que identifican un corte secundario con otro ranking propio. */
  periodMarkers?: string[];
}

const SPELLED_PERCENT =
  /\b(?:uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|veinte|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien)\b(?: y \w+)? por ciento/i;
const DOWN = /\b(?:cay[oó]|cayeron|baj[oó]|bajaron|disminuy[oó]|disminuyeron|se redujo|se redujeron|retrocedi[oó]|perdi[oó]|perdieron|descendi[oó]|se contrajo)(?=[\s,;:.]|$)/i;
const UP = /\b(?:creci[oó]|crecieron|subi[oó]|subieron|aument[oó]|aumentaron|se increment[oó])(?=[\s,;:.]|$)/i;
const WHOLE = /\b(total|marca|general|promedio|todas las regiones|en conjunto)\b/i;

/** Porcentajes escritos en un texto, con signo («−30,27 %» → −30,27). */
export function percentsIn(text: string): Array<{ value: number; decimals: number; sign: number }> {
  return percentTokens(text).map(({ value, decimals, sign }) => ({ value, decimals, sign }));
}

const finite = (values: Array<number | null>) => values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));

export function factPercents(facts: Facts): { changes: number[]; shares: number[] } {
  const rows = [...facts.byRegion, ...facts.byChannel, ...facts.byPresentation];
  return {
    changes: finite([facts.totals.pct, facts.totals.unitsPct, facts.totals.pricePct, ...rows.flatMap((row) => [row.pct, row.unitsPct])]),
    shares: finite(rows.map((row) => row.shareOfDecline)),
  };
}

/** Problema con los «%» de la oración: cifra ajena, de otra región, con el signo al revés o en palabras. */
function percentProblem(sentence: string, ctx: GroundingContext): string | null {
  if (!ctx.percents) return null;
  if (SPELLED_PERCENT.test(sentence)) return "cifra escrita en palabras: no se puede verificar";
  const tokens = percentsIn(sentence);
  if (tokens.length === 0) return null;
  const attributed = sourcesInQuery(sentence).length > 0 || CONTRAST_MARKER.test(sentence);
  const named = namesIn(sentence, ctx.regions);
  const bound = named.length === 1 && !WHOLE.test(sentence) ? ctx.regionPercents?.get(named[0]!) : undefined;
  const direction = DOWN.test(sentence) && !UP.test(sentence) ? -1 : UP.test(sentence) && !DOWN.test(sentence) ? 1 : 0;
  // Con un verbo de cambio solo valen variaciones; una parte de la caída no es «creció 50 %».
  const pool = bound ?? { changes: ctx.percents, shares: ctx.sharePercents ?? [] };
  const computed = direction !== 0 ? pool.changes : [...pool.changes, ...pool.shares];
  const evidence = attributed ? (ctx.evidencePercents ?? []).flatMap((x) => [x, -x]) : [];
  for (const token of tokens) {
    const factor = 10 ** token.decimals;
    const same = (x: number) => Math.abs(Math.round(Math.abs(x) * factor) / factor - token.value) < 1e-9;
    const candidates = [...computed, ...evidence].filter(same);
    if (candidates.length === 0) {
      return bound ? `cifra que no corresponde a ${named[0]} (${token.value} %)` : `cifra no calculada por el sistema (${token.value} %)`;
    }
    const wanted = token.sign !== 0 ? token.sign : direction;
    if (wanted !== 0 && !candidates.some((x) => Math.sign(x) === wanted || x === 0)) {
      return `el signo no coincide con los datos (${wanted < 0 ? "bajó" : "subió"} ${token.value} %)`;
    }
  }
  return null;
}

export function sentenceProblem(sentence: string, ctx: GroundingContext): string | null {
  const badNumbers = numbersIn(sentence, ctx.allowedNumbers);
  if (badNumbers.length > 0) return `cifra no verificable (${badNumbers.join(", ")})`;
  const percent = percentProblem(sentence, ctx);
  if (percent) return percent;
  if (MAGNITUDE_WORD.test(sentence) && (CHANGE_NOUN.test(sentence) || DOWN.test(sentence) || UP.test(sentence))) {
    return "calificativo de magnitud no calculado por el sistema";
  }

  if (CAUSAL_PATTERN.test(sentence) && !HEDGE_PATTERN.test(sentence)) {
    return "afirma causalidad sin diseño causal";
  }

  // En una comparación, decir que una cifra "coincide" contradice el veredicto
  // determinista aunque la oración no repita el número.
  const confirmsFigure =
    /\b(porcentaje|cifra|dato|afirmaci[oó]n|n[uú]mero)\b/i.test(sentence) &&
    /\b(coincid\w*|correct\w*|exact\w*|ciert\w*|v[aá]lid\w*)\b/i.test(sentence) &&
    !/\b(no|ni|sin|distint\w*|diferent\w*|err[oó]ne\w*)\b/i.test(sentence);
  if (confirmsFigure && ctx.claims.some((claim) => claim.verdict === "refutada" && claim.claimed_pct !== undefined)) {
    return "afirma que coincide con una cifra refutada por los datos";
  }

  const named = namesIn(sentence, ctx.regions);
  if (REGION_ASSERTION.test(sentence) && named.length > 0) {
    const sources = sourcesInQuery(sentence);
    for (const source of sources) {
      const sourceClaim = ctx.claims.find(
        (claim) => claim.source === source && claim.kind === "region_mas_afectada",
      );
      const claimedRegion = sourceClaim?.claimed.split(" ")[0];
      if (claimedRegion && !named.includes(claimedRegion)) {
        return `atribución incorrecta: ${sourceClaim!.source_id} señala a ${claimedRegion}, no a ${named.join("/")}`;
      }
    }
    const otherPeriod = ctx.periodMarkers?.some((marker) => marker && sentence.toLowerCase().includes(marker.toLowerCase()));
    if (
      ctx.worstRegion &&
      !named.includes(ctx.worstRegion) &&
      sources.length === 0 &&
      !CONTRAST_MARKER.test(sentence) &&
      !otherPeriod
    ) {
      return `contradice el ranking determinista (mayor caída: ${ctx.worstRegion})`;
    }
  }
  return null;
}

export function groundText(text: string, ctx: GroundingContext, dropped: DroppedSentence[]): string {
  const kept: string[] = [];
  for (const raw of sentences(text)) {
    const sentence = raw.replace(/\[(F\d+)\]/g, (ref, id: string) => (ctx.findingIds.has(id) ? ref : ""));
    const problem = sentenceProblem(sentence, ctx);
    if (problem) dropped.push({ text: raw, reason: problem });
    else kept.push(sentence.replace(/\s{2,}/g, " ").trim());
  }
  return kept.join(" ").trim();
}

const STOP_WORDS = new Set([
  "podria", "podrian", "posible", "relacionada", "relacionado", "relacionar", "relacion",
  "compatible", "afirmar", "sugiere", "tambien", "genero", "general", "respecto",
  "cualquier", "distintos", "distintas", "diferentes", "durante",
]);

/** Palabras de contenido, sin tildes ni plural, para comparar una cita con su texto. */
function contentWords(text: string, regions: string[]): Set<string> {
  const words = (text.toLowerCase().match(/[a-záéíóúñ]{4,}/g) ?? []).map((word) =>
    word.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/(?:es|s)$/, ""),
  );
  for (const region of regions) {
    if (text.toLowerCase().includes(region.toLowerCase())) words.push(region.toLowerCase());
  }
  return new Set(words.filter((word) => !STOP_WORDS.has(word)));
}

export function groundItems(
  items: CitedText[],
  ctx: GroundingContext,
  validIds: Set<string>,
  dropped: DroppedSentence[],
  requireEvidence: boolean,
  evidenceTexts?: Map<string, string>,
): CitedText[] {
  const out: CitedText[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    let ids = [...new Set(item.evidence_ids.filter((id) => validIds.has(id)))];
    if (requireEvidence && ids.length === 0) {
      dropped.push({ text: item.text, reason: "hipótesis sin fuente citada válida" });
      continue;
    }
    if (evidenceTexts && ids.length > 0) {
      const words = contentWords(item.text, ctx.regions);
      const relevant = ids.filter((id) => {
        const cited = contentWords(evidenceTexts.get(id) ?? "", ctx.regions);
        return [...words].some((word) => cited.has(word));
      });
      if (relevant.length > 0) ids = relevant;
      else if (requireEvidence) {
        dropped.push({ text: item.text, reason: "la fuente citada no menciona lo afirmado" });
        continue;
      }
    }
    const text = groundText(item.text, ctx, dropped);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push({ text, evidence_ids: ids });
  }
  return out;
}

export function validateAnswer(
  draft: AnswerDraft,
  facts: Facts,
  evidenceHits: EvidenceHit[],
  allChunks: EvidenceHit["chunk"][],
  intent: string,
): ValidationResult {
  const reasons: string[] = [];
  const resolvedIds = evidenceIds(allChunks);
  const flaggedIds = new Set(allChunks.filter((chunk) => isSecurityFlagged(chunk)).map((chunk) => chunk.id));

  if (draft.findings.length === 0) reasons.push("No hay hallazgos deterministas que respalden la respuesta");
  if (draft.conclusion.trim() === "") reasons.push("La conclusión está vacía");
  if (draft.answer_type !== intent) {
    reasons.push(`answer_type ${draft.answer_type} no corresponde a la intención ${intent}`);
  }

  const allowedCalcIds = new Set(facts.calc_ids);
  for (const finding of draft.findings) {
    for (const id of finding.calc_ids) {
      if (!allowedCalcIds.has(id)) reasons.push(`calc_id no existe: ${id}`);
    }
  }

  const citedIds = [
    ...draft.hypotheses.flatMap((item) => item.evidence_ids),
    ...draft.insufficient.flatMap((item) => item.evidence_ids),
    ...draft.findings.flatMap((item) => item.evidence_ids),
  ];
  for (const id of citedIds) {
    if (!resolvedIds.has(id)) reasons.push(`evidence_id no resuelto: ${id}`);
    if (flaggedIds.has(id)) reasons.push(`evidence_id marcado como seguridad: ${id}`);
  }

  // Defensa en profundidad: tras el filtrado no debería quedar nada de esto.
  const allowed = collectNumbers([facts, draft.findings, draft.conclusion]);
  collectNumbers(
    evidenceHits.filter((hit) => !isSecurityFlagged(hit.chunk)).map((hit) => hit.chunk.text),
    allowed,
  );
  const llmText = [
    draft.answer,
    ...draft.hypotheses.map((item) => item.text),
    ...draft.insufficient.map((item) => item.text),
    ...draft.caveats,
  ];
  for (const text of llmText) {
    for (const invalid of numbersIn(text, allowed)) reasons.push(`número no verificable: ${invalid}`);
    for (const sentence of sentences(text)) {
      if (CAUSAL_PATTERN.test(sentence) && !HEDGE_PATTERN.test(sentence)) {
        reasons.push(`causalidad no respaldada: ${sentence.slice(0, 80)}`);
      }
    }
  }

  if (intent === "reliability" && draft.insufficient.length === 0) {
    reasons.push("La pregunta de confiabilidad requiere un bloque de evidencia insuficiente");
  }

  const securityFlags = [
    ...draft.security_flags,
    ...evidenceHits.filter((hit) => isSecurityFlagged(hit.chunk)).map((hit) => hit.chunk.id),
    ...citedIds.filter((id) => flaggedIds.has(id)),
  ];

  return { ok: reasons.length === 0, reasons, securityFlags: [...new Set(securityFlags)] };
}
