import {
  assessCausality,
  cop,
  detectFactor,
  extractClaims,
  millions,
  num1,
  num2,
  pct,
  rankClaimsForQuery,
  pct1,
  regionPct,
  sourcesInQuery,
  triangulate,
  type CausalAssessment,
  type Claim,
  type SourceKind,
  type TriangulationRow,
} from "./claims";
import { comparePeriods, describePeriod, inPeriod, ofPeriod, type PeriodName } from "./periods";
import type { EvidenceChunk, Facts } from "./types";

/**
 * Planificación de contenido determinista (Puduppully, Dong y Lapata, 2019):
 * el código decide QUÉ se afirma y con qué cifras; el LLM solo decide CÓMO
 * conectarlo en prosa y qué hipótesis documentales lo acompañan. Toda cifra
 * visible sale de aquí, como en PAL (Gao et al., 2023): el cálculo se delega
 * a código ejecutable, no al modelo.
 */

export type Intent = "quantitative" | "integrated" | "contrast" | "reliability" | "insufficient";

export interface Finding {
  id: string;
  kind: "alcance" | "dato" | "contraste" | "causalidad" | "triangulacion";
  text: string;
  calc_ids: string[];
  evidence_ids: string[];
  formula?: string;
}

export interface KeyFigure {
  /** La cifra «titular» va en la frase principal y no se repite como tarjeta. */
  role: "titular" | "clave";
  label: string;
  value: string;
  direction: "baja" | "sube" | "sin cambio" | null;
  compare: string;
  how: string;
  finding_id: string;
  calc_id: string;
}

export interface Certainty {
  level: "medido" | "contrastado" | "hipotesis" | "fuera_de_alcance";
  label: string;
  detail: string;
}

export interface Periods {
  t1: string;
  t2: string;
  t1_short: string;
  t2_short: string;
  t1_months: string;
  t2_months: string;
}

export type Metric = "venta_neta_cop" | "unidades";
export type Dimension = "region" | "canal" | "presentacion";

export interface FindingOptions {
  metric?: Metric;
  /** Misma marca sin filtro de región; si no, una región filtrada sería «la mayor caída de 1». */
  wide?: Facts;
  /** Dos marcas citadas en la pregunta: se calculan y se explican por separado. */
  brands?: Facts[];
  /** Segundo corte temporal (p. ej. Q4) con su propio ranking. */
  quarterFacts?: Facts;
  /** Etiqueta del alcance cuando la pregunta nombra varias marcas. */
  scope?: string;
}

/** Desglose pedido por la pregunta; un filtro fijo en esa dimensión no se puede desglosar. */
export function detectDimension(query: string, facts: Facts): Dimension {
  if (/presentaci[oó]n|formato/i.test(query) && !facts.filters.presentacion) return "presentacion";
  if (/\bcanal(es)?\b/i.test(query) && !facts.filters.canal) return "canal";
  return "region";
}

interface MetricRow {
  key: string;
  T1: number;
  T2: number;
  abs: number;
  pct: number | null;
}

const DIMENSION_INFO: Record<Dimension, { label: string; the: "la" | "el"; calcIds: string[] }> = {
  region: { label: "región", the: "la", calcIds: ["region_pct", "region_abs"] },
  canal: { label: "canal", the: "el", calcIds: ["channel"] },
  presentacion: { label: "presentación", the: "la", calcIds: ["presentation"] },
};

function dimensionRows(facts: Facts, dimension: Dimension, metric: Metric): MetricRow[] {
  const rows =
    dimension === "region" ? facts.byRegion : dimension === "canal" ? facts.byChannel : facts.byPresentation;
  return rows.map((row) =>
    metric === "unidades"
      ? { key: row.key, T1: row.unitsT1, T2: row.unitsT2, abs: row.unitsT2 - row.unitsT1, pct: row.unitsPct }
      : { key: row.key, T1: row.T1, T2: row.T2, abs: row.abs, pct: row.pct },
  );
}

function totalRow(facts: Facts, metric: Metric): MetricRow {
  const t = facts.totals;
  return metric === "unidades"
    ? { key: "total", T1: t.unitsT1, T2: t.unitsT2, abs: t.unitsT2 - t.unitsT1, pct: t.unitsPct }
    : { key: "total", T1: t.T1, T2: t.T2, abs: t.abs, pct: t.pct };
}

const unitsFormat = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });

function amount(value: number, metric: Metric): string {
  return metric === "unidades" ? `${value < 0 ? "−" : ""}${unitsFormat.format(Math.abs(value))} uds` : cop(value);
}

function short(value: number, metric: Metric): string {
  return metric === "unidades" ? amount(value, metric) : millions(value);
}

export interface FindingSet {
  conclusion: string;
  findings: Finding[];
  claims: Claim[];
  causal: CausalAssessment | null;
  triangulation: TriangulationRow[];
  key_figures: KeyFigure[];
  certainty: Certainty;
  periods: Periods;
}

export function periodNames(facts: Facts): { a: PeriodName; b: PeriodName } {
  return {
    a: describePeriod(facts.months.filter((month) => month <= facts.quarter_split)),
    b: describePeriod(facts.months.filter((month) => month > facts.quarter_split)),
  };
}

export function periodLabels(facts: Facts): Periods {
  const { a, b } = periodNames(facts);
  return { t1: a.name, t2: b.name, t1_short: a.short, t2_short: b.short, t1_months: a.months, t2_months: b.months };
}

export function scopeLabel(facts: Facts): string {
  const parts = [facts.filters.brand ?? "todas las marcas"];
  for (const key of ["region", "canal", "presentacion"] as const) {
    if (facts.filters[key]) parts.push(String(facts.filters[key]));
  }
  return parts.join(" · ");
}

function subject(facts: Facts, metric: Metric): string {
  const f = facts.filters;
  return (
    (metric === "unidades" ? "Las unidades vendidas" : "Las ventas netas") +
    (f.brand ? ` de ${f.brand}` : "") +
    (f.region ? ` en ${f.region}` : "") +
    (f.canal ? `, canal ${f.canal}` : "") +
    (f.presentacion ? `, presentación ${f.presentacion}` : "")
  );
}

function direction(value: number | null): KeyFigure["direction"] {
  if (value === null) return null;
  return value < 0 ? "baja" : value > 0 ? "sube" : "sin cambio";
}

function moved(value: number | null, plural = true): string {
  if (value === null) return plural ? "no se pueden comparar" : "no se puede comparar";
  if (value === 0) return plural ? "no cambiaron" : "no cambió";
  const abs = pct1(Math.abs(value)).replace(/^\+/, "");
  return value < 0 ? `${plural ? "bajaron" : "bajó"} ${abs}` : `${plural ? "subieron" : "subió"} ${abs}`;
}

function changeFormula(t1: number, t2: number, change: number | null, metric: Metric, p: { a: PeriodName; b: PeriodName }): string {
  return (
    `Variación % = (valor ${ofPeriod(p.b)} ÷ valor ${ofPeriod(p.a)} − 1) × 100\n` +
    `= (${amount(t2, metric)} ÷ ${amount(t1, metric)} − 1) × 100 = ${pct(change)}`
  );
}

function shareFormula(part: number, total: number, share: number, metric: Metric, name: string): string {
  return (
    `Parte de la caída = diferencia de ${name} ÷ diferencia total × 100\n` +
    `= ${amount(part, metric)} ÷ ${amount(total, metric)} × 100 = ${num2(share)} %`
  );
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function listWords(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;
}

const claimNumbersIn = (text: string): number[] =>
  [...text.matchAll(/\d+(?:[.,]\d+)?\s*(?:%|por ciento)/gi)]
    .map((match) => Number(match[0].replace(/[^\d.,]/g, "").replace(",", ".")))
    .filter(Number.isFinite);

const VERDICT_TEXT: Record<Claim["verdict"], string> = {
  soportada: "Coincide con los datos",
  refutada: "Los datos lo contradicen",
  no_verificable: "No se puede comprobar con ventas",
};

const SOURCE_NAME: Record<SourceKind, string> = {
  reporte: "el reporte comercial",
  consumidor: "la investigación de consumidor",
  canales: "las observaciones de canales",
  otro: "el documento",
};

const READING_TEXT: Record<TriangulationRow["reading"], string> = {
  convergente: "lo dicen al menos dos tipos de fuente en la región más afectada",
  parcial: "lo mencionan varios tipos de fuente, pero no juntos en la región más afectada",
  solo_una_fuente: "lo menciona un solo tipo de fuente",
  sin_evidencia: "ninguna fuente lo menciona",
};

const MISSING_TEXT: Record<string, string> = {
  "Medición en los datos": "medir el factor en los datos",
  "Temporalidad (antes / después)": "observaciones de antes y después",
  "Consistencia entre fuentes": "que varias fuentes coincidan",
  "Coherencia espacial": "que el factor aparezca justo donde más cae",
  "Diseño causal o grupo de control": "un grupo de comparación",
  "Cuantificación declarada por la fuente": "un método detrás de la cifra que da la fuente",
  "Explicaciones alternativas": "descartar otras explicaciones",
};

export function buildFindings(
  intent: Intent,
  query: string,
  facts: Facts,
  chunks: EvidenceChunk[],
  options: FindingOptions = {},
): FindingSet {
  const findings: Finding[] = [];
  const add = (finding: Omit<Finding, "id">): string => {
    const id = `F${findings.length + 1}`;
    findings.push({ id, ...finding });
    return id;
  };
  const keyFigures: KeyFigure[] = [];
  const periods = periodLabels(facts);
  const names = periodNames(facts);
  const { a: t1, b: t2 } = names;
  const scope = options.scope ?? scopeLabel(facts);
  const wide = facts.filters.region && options.wide ? options.wide : facts;
  const worst = wide.ranking.tiedWorst.length > 1 ? wide.ranking.tiedWorst.join(" y ") : wide.ranking.worstRegion;
  const worstRow = wide.byRegion.find((row) => row.key === wide.ranking.worstRegion);
  const multiRegion = wide.byRegion.length > 1 && worstRow !== undefined;
  const worstLabel = (worstRow?.pct ?? 0) < 0 ? "la mayor caída" : "la variación más baja";

  const quality = facts.quality;
  const normalized = Math.max(quality.issues.length - quality.quarantined.length, 0);
  add({
    kind: "alcance",
    text:
      `Datos usados: ${scope}; se compara ${t1.the} con ${t2.the}. ${facts.universe.clean_rows} filas válidas; ` +
      `se apartaron ${quality.quarantined.length} filas con errores (no entran en ningún cálculo) y se corrigieron ${normalized} valores (marca, espacios, unidades faltantes).`,
    calc_ids: ["dataset_range", "quality"],
    evidence_ids: [],
  });

  const changeText = (name: string, row: MetricRow, metric: Metric, p: { a: PeriodName; b: PeriodName } = names) =>
    `${name}: de ${amount(row.T1, metric)} ${inPeriod(p.a)} a ${amount(row.T2, metric)} ${inPeriod(p.b)}; diferencia de ${amount(row.abs, metric)} (${pct(row.pct)}).`;

  const totalFinding = (metric: Metric = "venta_neta_cop") => {
    const total = totalRow(facts, metric);
    const id = add({
      kind: "dato",
      text: changeText(`Total de ${metric === "unidades" ? "unidades" : "ventas netas"}`, total, metric),
      calc_ids: ["total"],
      evidence_ids: [],
      formula: changeFormula(total.T1, total.T2, total.pct, metric, names),
    });
    return { id, total };
  };

  const figure = (
    role: KeyFigure["role"],
    label: string,
    row: MetricRow,
    metric: Metric,
    findingId: string,
    calcId: string,
  ) =>
    keyFigures.push({
      role,
      label,
      value: pct1(row.pct),
      direction: direction(row.pct),
      compare: `${short(row.T1, metric)} en ${t1.short} → ${short(row.T2, metric)} en ${t2.short}`,
      how: changeFormula(row.T1, row.T2, row.pct, metric, names),
      finding_id: findingId,
      calc_id: calcId,
    });

  const shareFigure = (name: string, label: string, part: number, total: number, share: number, metric: Metric, findingId: string) =>
    keyFigures.push({
      role: "clave",
      label,
      value: `${num1(share)} %`,
      direction: null,
      // El titular ya muestra uno de los dos montos.
      compare: facts.filters.region
        ? `de una caída total de ${short(total, metric)} en ${wide.filters.brand ?? "todas las marcas"}`
        : `${short(part, metric)} de la caída total`,
      how: shareFormula(part, total, share, metric, name),
      finding_id: findingId,
      calc_id: "decline_share",
    });

  const worstMetricRow = (): MetricRow | null =>
    worstRow ? { key: worstRow.key, T1: worstRow.T1, T2: worstRow.T2, abs: worstRow.abs, pct: worstRow.pct } : null;

  const worstFinding = (card: boolean) => {
    const row = worstMetricRow();
    if (!multiRegion || !row) return;
    const id = add({
      kind: "dato",
      text: `${row.key} tuvo ${worstLabel} de las ${wide.byRegion.length} regiones. ${changeText("Ventas netas", row, "venta_neta_cop")}`,
      calc_ids: ["region_pct", "region_abs"],
      evidence_ids: [],
      formula: changeFormula(row.T1, row.T2, row.pct, "venta_neta_cop", names),
    });
    if (card) figure("clave", `${row.key}: ${worstLabel} de las ${wide.byRegion.length} regiones`, row, "venta_neta_cop", id, "region_pct");
  };

  const shareFinding = (card: boolean) => {
    if (!multiRegion || !worstRow || wide.totals.abs >= 0 || worstRow.abs >= 0) return;
    const brand = wide.filters.brand ?? "todas las marcas";
    const id = add({
      kind: "dato",
      text: `${worstRow.key} explica el ${num2(worstRow.shareOfDecline)} % de la caída total de ${brand} (${cop(worstRow.abs)} de ${cop(wide.totals.abs)}).`,
      calc_ids: ["decline_share"],
      evidence_ids: [],
      formula: shareFormula(worstRow.abs, wide.totals.abs, worstRow.shareOfDecline, "venta_neta_cop", worstRow.key),
    });
    if (card) {
      shareFigure(worstRow.key, `Parte de la caída de ${brand} que está en ${worstRow.key}`, worstRow.abs, wide.totals.abs, worstRow.shareOfDecline, "venta_neta_cop", id);
    }
  };

  const rankingFinding = () => {
    if (!multiRegion) return;
    const order = wide.ranking.order.map((region) => `${region} ${pct(regionPct(wide, region))}`).join(" · ");
    add({
      kind: "dato",
      text: `Variación de ventas netas por región, de la mayor caída a la mejor variación: ${order}.`,
      calc_ids: ["region_pct"],
      evidence_ids: [],
    });
  };

  const decompositionFinding = (): string => {
    const { volumeEffect, priceMixEffect } = facts.decomposition;
    const driver =
      Math.abs(volumeEffect) >= Math.abs(priceMixEffect)
        ? volumeEffect < 0
          ? "vender menos unidades"
          : "vender más unidades"
        : "cambios de precio o de mezcla de productos";
    add({
      kind: "dato",
      text:
        `De dónde viene la diferencia: por la cantidad de unidades vendidas, ${cop(volumeEffect)}; por cambios de precio o de mezcla de productos, ${cop(priceMixEffect)}. ` +
        `Unidades ${pct(facts.totals.unitsPct)}; precio promedio por unidad ${pct(facts.totals.pricePct)}. La explica sobre todo ${driver}.`,
      calc_ids: ["decomposition"],
      evidence_ids: [],
      formula:
        `Efecto de las unidades = (unidades ${ofPeriod(t2)} − unidades ${ofPeriod(t1)}) × precio promedio ${ofPeriod(t1)}\n` +
        `Efecto de precio o mezcla = unidades ${ofPeriod(t2)} × (precio promedio ${ofPeriod(t2)} − precio promedio ${ofPeriod(t1)})\n` +
        `${cop(volumeEffect)} + ${cop(priceMixEffect)} = ${cop(facts.totals.abs)}`,
    });
    return driver;
  };

  const breakdownFinding = (label: string, rows: Facts["byChannel"], calcId: string) => {
    if (rows.length < 2) return;
    add({
      kind: "dato",
      text: `Por ${label}: ${rows.map((row) => `${row.key} ${cop(row.T1)} → ${cop(row.T2)} (${pct(row.pct)})`).join(" · ")}.`,
      calc_ids: [calcId],
      evidence_ids: [],
    });
  };

  let conclusion: string;
  let certainty: Certainty;
  let claims: Claim[] = [];
  let causal: CausalAssessment | null = null;
  let triangulation: TriangulationRow[] = [];

  if (intent === "quantitative" && options.brands && options.brands.length > 1) {
    const metric: Metric = options.metric ?? "venta_neta_cop";
    const metricLabel = metric === "unidades" ? "unidades" : "ventas netas";
    const named = options.brands.map((item) => ({
      label: item.filters.brand ?? "marca",
      total: totalRow(item, metric),
    }));
    named.forEach(({ label, total }, index) => {
      const id = add({
        kind: "dato",
        text: changeText(`Total de ${metricLabel} de ${label}`, total, metric),
        calc_ids: ["total"],
        evidence_ids: [],
        formula: changeFormula(total.T1, total.T2, total.pct, metric, names),
      });
      figure(index === 0 ? "titular" : "clave", `${label}: ${moved(total.pct, false)}`, total, metric, id, "total");
    });
    add({
      kind: "dato",
      text: `${named.map((item) => item.label).join(" y ")} aparecen como marcas distintas en el dataset: no se unifican.`,
      calc_ids: [],
      evidence_ids: [],
    });
    const signs = new Set(named.map((item) => Math.sign(item.total.pct ?? 0)));
    conclusion =
      named.map(({ label, total }) => `${label} ${moved(total.pct, false)} (${short(total.abs, metric)})`).join("; ") +
      ` ${comparePeriods(t1, t2)}. No se unen: ${
        signs.size > 1 ? "sus variaciones van en direcciones opuestas" : "el dataset las distingue como marcas separadas"
      }.`;
    certainty = {
      level: "medido",
      label: "Dato medido",
      detail: "Cada marca se calculó por separado con todas sus filas válidas.",
    };
  } else if (intent === "quantitative") {
    const metric: Metric = options.metric ?? "venta_neta_cop";
    const metricLabel = metric === "unidades" ? "unidades" : "ventas netas";
    const dimension = detectDimension(query, facts);
    const info = DIMENSION_INFO[dimension];
    const rows = dimensionRows(facts, dimension, metric).filter((row) => row.pct !== null);
    const ranked = [...rows].sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0) || a.abs - b.abs || a.key.localeCompare(b.key));
    const lowest = ranked.length > 1 ? ranked[0] : undefined;
    const falls = (lowest?.pct ?? 0) < 0;
    const lowestLabel = falls ? `la mayor caída de ${metricLabel}` : `la variación más baja de ${metricLabel}`;

    const { id: totalId, total } = totalFinding(metric);
    figure("titular", subject(facts, metric), total, metric, totalId, "total");
    // «¿Y el dinero?», «distigue COP de unidades»: dos métricas en la misma
    // pregunta. El código calcula ambas; el LLM no elige cuál mostrar.
    const otherMetric: Metric | null =
      /\b(unidades|volumen)\b/i.test(query) && /\b(cop|dinero|importe|ventas netas)\b/i.test(query)
        ? metric === "unidades" ? "venta_neta_cop" : "unidades"
        : null;
    let otherMetricText = "";
    if (otherMetric) {
      const other = totalRow(facts, otherMetric);
      const otherId = add({
        kind: "dato",
        text: changeText(`Total de ${otherMetric === "unidades" ? "unidades" : "ventas netas"}`, other, otherMetric),
        calc_ids: ["total"],
        evidence_ids: [],
        formula: changeFormula(other.T1, other.T2, other.pct, otherMetric, names),
      });
      figure(
        "clave",
        `Total de ${otherMetric === "unidades" ? "unidades" : "ventas netas"}`,
        other,
        otherMetric,
        otherId,
        "total",
      );
      // Dos decimales para que unidades y COP con el mismo redondeo a un
      // decimal no parezcan la misma cifra con signos opuestos.
      otherMetricText =
        ` En ${otherMetric === "unidades" ? "unidades" : "COP"}, ` +
        `${(other.pct ?? 0) < 0 ? "bajó" : "subió"} ${num2(Math.abs(other.pct ?? 0))} % (${short(other.abs, otherMetric)}).`;
    }
    if (lowest) {
      const tied = dimension === "region"
        ? facts.ranking.tiedWorst.filter((key) => ranked.some((row) => row.key === key))
        : ranked.filter((row) => Math.abs((row.pct ?? 0) - (lowest.pct ?? 0)) < 0.005).map((row) => row.key);
      const tiedText = tied.length > 1 ? ` Hay empate entre ${listWords(tied)}.` : "";
      const id = add({
        kind: "dato",
        text: `Por ${info.label}, ${lowest.key} tuvo ${lowestLabel} (${ranked.length} en total). ${changeText(lowest.key, lowest, metric)}${tiedText}`,
        calc_ids: info.calcIds,
        evidence_ids: [],
        formula: changeFormula(lowest.T1, lowest.T2, lowest.pct, metric, names),
      });
      figure("clave", `${tied.length > 1 ? `Empate: ${listWords(tied)}` : lowest.key}: ${info.the} ${falls ? "que más cayó" : "de variación más baja"} de ${ranked.length}`, lowest, metric, id, info.calcIds[0]!);
      add({
        kind: "dato",
        text: `Variación de ${metricLabel} por ${info.label}, de la mayor caída a la mejor variación: ${ranked.map((row) => `${row.key} ${pct(row.pct)} (${amount(row.T1, metric)} → ${amount(row.T2, metric)})`).join(" · ")}.`,
        calc_ids: info.calcIds,
        evidence_ids: [],
      });
      if (total.abs < 0 && lowest.abs < 0) {
        const share = (lowest.abs / total.abs) * 100;
        const shareId = add({
          kind: "dato",
          text: `${lowest.key} explica el ${num2(share)} % de la caída total de ${metricLabel} (${amount(lowest.abs, metric)} de ${amount(total.abs, metric)}).`,
          calc_ids: ["decline_share"],
          evidence_ids: [],
          formula: shareFormula(lowest.abs, total.abs, share, metric, lowest.key),
        });
        shareFigure(lowest.key, `Parte de la caída que está en ${lowest.key}`, lowest.abs, total.abs, share, metric, shareId);
      }
    }
    decompositionFinding();
    if (dimension !== "region") rankingFinding();
    if (dimension !== "canal") breakdownFinding("canal", facts.byChannel, "channel");
    if (dimension !== "presentacion") breakdownFinding("presentación", facts.byPresentation, "presentation");
    // Con dos métricas, el titular también usa dos decimales: redondear una a
    // un decimal y la otra a dos sugiere precisiones distintas y puede ocultar
    // que una sube mientras la otra baja.
    const primaryChange = otherMetric
      ? `${(total.pct ?? 0) < 0 ? "bajaron" : "subieron"} ${num2(Math.abs(total.pct ?? 0))} %`
      : moved(total.pct);
    conclusion =
      `${subject(facts, metric)} ${primaryChange} (${short(total.abs, metric)}) ${comparePeriods(t1, t2)}.` +
      otherMetricText +
      (lowest
        ? ` Por ${info.label}, ${info.the} ${falls ? "que más cayó" : "de variación más baja"} es ${dimension === "region" && facts.ranking.tiedWorst.length > 1 ? `empate entre ${listWords(facts.ranking.tiedWorst)}` : lowest.key}.`
        : "");
    certainty = {
      level: "medido",
      label: "Dato medido",
      detail: "Calculado con todas las ventas válidas del período. Dice cuánto y dónde cambió, no por qué.",
    };
  } else if (intent === "contrast") {
    const wanted = sourcesInQuery(query);
    const region = facts.filters.region ?? null;
    // Las que ordenan regiones o atribuyen la caída también hablan de la región filtrada.
    claims = rankClaimsForQuery(extractClaims(chunks, wide), query)
      .filter((claim) => wanted.length === 0 || wanted.includes(claim.source))
      .filter(
        (claim) =>
          !region ||
          claim.region === region ||
          claim.kind === "region_mas_afectada" ||
          claim.kind === "atribucion_causal" ||
          // La cifra total de la marca también se comprueba cuando la pregunta
          // pone un filtro de región para validar lo que dicen los documentos.
          claim.calc_ids.includes("total"),
      )
      .map((claim, index) => ({ ...claim, id: `C${index + 1}` }));
    const { id: totalId, total } = totalFinding();
    worstFinding(false);
    const claimFinding = new Map<string, string>();
    for (const claim of claims) {
      const row = claim.observed_pct !== undefined ? wide.byRegion.find((item) => item.key === claim.region) : undefined;
      claimFinding.set(
        claim.id,
        add({
          kind: "contraste",
          text: `${VERDICT_TEXT[claim.verdict]}. ${claim.source_id} afirma: «${claim.claimed}». Los datos muestran: ${claim.observed}`,
          calc_ids: claim.calc_ids,
          evidence_ids: [claim.source_id],
          ...(row ? { formula: changeFormula(row.T1, row.T2, row.pct, "venta_neta_cop", names) } : {}),
        }),
      );
    }
    const cited = query.match(/\b[A-Z]{2,6}(?:-[A-Z0-9]{1,6})*-\d{1,4}\b/g) ?? [];
    const refuted = claims.filter((claim) => claim.verdict === "refutada");
    const supported = claims.filter((claim) => claim.verdict === "soportada");
    const unverifiable = claims.filter((claim) => claim.verdict === "no_verificable");
    const main =
      refuted.find((claim) => (cited as string[]).includes(claim.source_id)) ??
      refuted.find((claim) => claim.calc_ids.includes("total") && claimNumbersIn(query).some((value) => claim.claimed_pct !== undefined && Math.abs(value - Math.abs(claim.claimed_pct)) < 0.05)) ??
      refuted.find((claim) => claim.kind === "variacion_reportada" && claimNumbersIn(query).some((value) => claim.claimed_pct !== undefined && Math.abs(value - Math.abs(claim.claimed_pct)) < 0.05)) ??
      refuted.find((claim) => claim.kind === "region_mas_afectada" && region !== null && claim.region !== null && claim.region !== region) ??
      refuted.find((claim) => claim.kind === "variacion_reportada" && region !== null && claim.region === region) ??
      refuted.find((claim) => claim.kind === "region_mas_afectada") ??
      refuted.find((claim) => claim.kind === "variacion_reportada");
    const verdictWord =
      refuted.length > 0 ? "No del todo" : unverifiable.length > 0 ? "En parte: no todo se puede comprobar" : "Sí, coinciden con los datos";
    let detail = "";
    const mainRow = main ? wide.byRegion.find((item) => item.key === (main.kind === "region_mas_afectada" ? worst : main.region)) : undefined;
    const dimensionRow = main && main.region === null && main.observed_pct !== undefined
      ? [...wide.byChannel, ...wide.byPresentation].find((item) => item.pct === main.observed_pct)
      : undefined;
    const totalMetric: Metric | null =
      main?.calc_ids.includes("total") && main.observed_pct !== undefined
        ? Math.abs(main.observed_pct - (wide.totals.unitsPct ?? Number.NaN)) < 0.0001 ? "unidades" : "venta_neta_cop"
        : null;
    if (main && (mainRow || dimensionRow || totalMetric)) {
      const sourceRow = totalMetric ? totalRow(wide, totalMetric) : mainRow ?? dimensionRow!;
      const metric = totalMetric ?? "venta_neta_cop";
      const row: MetricRow = { key: sourceRow.key, T1: sourceRow.T1, T2: sourceRow.T2, abs: sourceRow.abs, pct: sourceRow.pct };
      const calcId = totalMetric ? "total" : dimensionRow ? (wide.byChannel.includes(dimensionRow) ? "channel" : "presentation") : "region_pct";
      figure(
        "titular",
        totalMetric ? `Total de ${totalMetric === "unidades" ? "unidades" : "ventas netas"}` : dimensionRow ? `${dimensionRow.key}: variación unificada` : `Ventas netas de ${row.key}`,
        row,
        metric,
        claimFinding.get(main.id) ?? totalId,
        calcId,
      );
      detail =
        totalMetric && main.claimed_pct !== undefined
          ? `: ${SOURCE_NAME[main.source]} dice ${pct(main.claimed_pct)} en ${totalMetric === "unidades" ? "unidades" : "COP"}, pero los datos muestran ${pct(row.pct)}`
          : dimensionRow && main.kind === "variacion_reportada" && main.claimed_pct !== undefined
            ? `: ${SOURCE_NAME[main.source]} dice ${pct(main.claimed_pct)}, pero al unificar las grafías de ${dimensionRow.key} la variación es ${pct(row.pct)}`
            : main.kind === "variacion_reportada" && main.claimed_pct !== undefined
              ? `: ${SOURCE_NAME[main.source]} dice que ${main.region} ${moved(main.claimed_pct, false)}, pero los datos muestran que ${moved(row.pct, false)}`
              : wide.ranking.tiedWorst.length > 1 && main.region && wide.ranking.tiedWorst.includes(main.region)
                ? `: ${SOURCE_NAME[main.source]} dice que ${main.region} es la región con mayor caída; hay empate con ${wide.ranking.tiedWorst.filter((item) => item !== main.region).join(", ")} (${pct1(row.pct)})`
                : `: ${SOURCE_NAME[main.source]} dice que ${main.region} es la región con mayor caída, pero es ${row.key} (${pct1(row.pct)})`;
    } else {
      figure("titular", subject(facts, "venta_neta_cop"), total, "venta_neta_cop", totalId, "total");
    }
    conclusion =
      claims.length === 0
        ? "No se encontraron afirmaciones de los documentos que se puedan comprobar con los datos de ventas."
        : `${verdictWord}${detail}.`;
    // Si la pregunta cita varias cifras, el veredicto debe cubrirlas todas:
    // la conclusión nombra las contradicciones adicionales que se le pidieron.
    const askedNumbers = claimNumbersIn(query);
    const extraRefuted = refuted
      .filter((claim) => claim !== main)
      .filter((claim) => {
        if (claim.kind === "region_mas_afectada") return main?.kind !== "region_mas_afectada";
        if (claim.claimed_pct === undefined) return false;
        if (!askedNumbers.some((value) => Math.abs(value - Math.abs(claim.claimed_pct!)) < 0.05)) return false;
        // Un mismo número citado en el reporte como total y como región: el
        // total manda; la región es una duplicación del cuadro mal maquetado.
        return !claim.calc_ids.includes("region_pct") || !refuted.some(
          (other) =>
            other !== claim &&
            other.calc_ids.includes("total") &&
            other.claimed_pct !== undefined &&
            Math.abs(Math.abs(other.claimed_pct) - Math.abs(claim.claimed_pct!)) < 0.05,
        );
      })
      .filter(
        (claim, index, all) =>
          all.findIndex(
            (other) =>
              other.kind === claim.kind && other.region === claim.region && other.observed === claim.observed,
          ) === index,
      )
      .slice(0, 2);
    if (extraRefuted.length > 0 && claims.length > 0) {
      const extras = extraRefuted
        .map((claim) =>
          claim.claimed_pct !== undefined && claim.observed_pct !== undefined
            ? `${SOURCE_NAME[claim.source]} dice ${pct(claim.claimed_pct)}, pero los datos muestran ${pct(claim.observed_pct)}`
            : `${SOURCE_NAME[claim.source]} dice que ${claim.region} es la región con mayor caída; ${lowerFirst(claim.observed.split(";")[0]!)}`,
        )
        .join("; ");
      conclusion += ` ${extras.charAt(0).toUpperCase()}${extras.slice(1)}.`;
    }
    certainty = {
      level: "contrastado",
      label: "Comparado con los datos de ventas",
      detail:
        claims.length === 0
          ? "No hay afirmaciones comprobables en las fuentes consultadas."
          : // En palabras: los conteos exactos están en «Ver detalle».
            (refuted.length > 0
              ? supported.length > 0
                ? "Algunas afirmaciones coinciden con los datos y otras los contradicen"
                : "Ninguna afirmación coincide con los datos"
              : supported.length > 0
                ? "Las afirmaciones que se pueden comprobar coinciden con los datos"
                : "Ninguna afirmación se puede comprobar con ventas") +
            (unverifiable.length > 0 && (refuted.length > 0 || supported.length > 0)
              ? "; otras no se pueden comprobar con ventas"
              : "") +
            ". Cada una está en «Ver detalle».",
    };
  } else if (intent === "reliability") {
    claims = extractClaims(chunks, wide);
    causal = assessCausality(detectFactor(query), wide, chunks, claims);
    const { id: totalId, total } = totalFinding();
    decompositionFinding();
    for (const criterion of causal.criteria) {
      const status =
        criterion.status === "a_favor" ? "a favor" : criterion.status === "en_contra" ? "en contra" : "sin datos";
      add({
        kind: "causalidad",
        text: `${criterion.criterion} (${status}): ${criterion.detail}`,
        calc_ids: criterion.calc_ids,
        evidence_ids: criterion.evidence_ids,
      });
    }
    conclusion = causal.conclusion;
    figure("clave", `Lo medido: ${lowerFirst(subject(facts, "venta_neta_cop"))}`, total, "venta_neta_cop", totalId, "total");
    if (options.wide && (facts.filters.presentacion || facts.filters.canal)) {
      const overall = totalRow(options.wide, "venta_neta_cop");
      const units = totalRow(facts, "unidades");
      const changeWords = (value: number | null) => `${(value ?? 0) < 0 ? "bajó" : "subió"} ${num2(Math.abs(value ?? 0))} %`;
      conclusion +=
        ` Lo medido: ${scopeLabel(options.wide)} ${changeWords(overall.pct)} en COP;` +
        ` ${scopeLabel(facts)} ${changeWords(total.pct)} en COP y ${changeWords(units.pct)} en unidades.`;
    }
    const missing = causal.criteria
      .filter((criterion) => criterion.status !== "a_favor")
      .map((criterion) => MISSING_TEXT[criterion.criterion] ?? criterion.criterion.toLowerCase());
    certainty = wide.design_flag
      ? { level: "contrastado", label: "Hay un diseño causal declarado", detail: "Revisa los criterios antes de concluir." }
      : {
          level: "hipotesis",
          label: "Hipótesis, no demostrada",
          detail: missing.length > 0 ? `Para afirmar la causa faltaría: ${listWords(missing)}.` : "Faltan datos para afirmar la causa.",
        };
  } else if (intent === "integrated") {
    triangulation = triangulate(wide, chunks, facts);
    const regionFiltered = Boolean(facts.filters.region);
    const { id: totalId, total } = totalFinding();
    figure("titular", subject(facts, "venta_neta_cop"), total, "venta_neta_cop", totalId, "total");
    if (!regionFiltered) worstFinding(true);
    shareFinding(true);
    const driver = decompositionFinding();
    const ranked = [...triangulation]
      .filter((row) => row.reading !== "sin_evidencia")
      .sort(
        (a, b) =>
          Number(b.reading === "convergente") - Number(a.reading === "convergente") ||
          Object.values(b.sources).flat().length - Object.values(a.sources).flat().length,
      );
    for (const row of ranked) {
      // Alterna entre tipos de fuente para que cada una quede representada.
      const lists = Object.values(row.sources);
      const ids: string[] = [];
      for (let index = 0; ids.length < lists.flat().length; index += 1) {
        for (const list of lists) if (list[index]) ids.push(list[index]!);
      }
      const kinds = Object.entries(row.sources)
        .filter(([, list]) => list.length > 0)
        .map(([kind]) => kind);
      add({
        kind: "triangulacion",
        text:
          `Tema ${row.theme}: ${READING_TEXT[row.reading]}. ${ids.length} fragmentos en ${kinds.join(", ")}; ` +
          `regiones ${row.regions.map((item) => `${item.region} ${pct(item.pct)}`).join(", ") || "sin región"}. Datos: ${row.data_signal}`,
        calc_ids: row.calc_ids,
        evidence_ids: ids.slice(0, 6),
      });
    }
    const convergent = ranked.filter((row) => row.reading === "convergente").map((row) => row.theme);
    const falls = (total.pct ?? 0) < 0;
    conclusion =
      `${subject(facts, "venta_neta_cop")} ${moved(total.pct)} (${millions(total.abs)}) ${comparePeriods(t1, t2)}` +
      (falls ? `, sobre todo por ${driver}` : "") +
      "." +
      (!regionFiltered && multiRegion && falls ? ` La caída se concentra en ${worstRow!.key}.` : "") +
      (convergent.length > 0
        ? ` Varias fuentes coinciden en señalar ${listWords(convergent)} como posibles explicaciones.`
        : " Ninguna explicación la respaldan a la vez varias fuentes.");
    if (!regionFiltered && multiRegion && /\bregi[oó]n(es)?\b/i.test(query) && worstRow) {
      // Con caída, la frase anterior ya nombró la región; aquí solo se añade la cifra.
      conclusion += wide.ranking.tiedWorst.length > 1
        ? ` La menor variación es un empate entre ${listWords(wide.ranking.tiedWorst)} (${pct1(worstRow.pct)}).`
        : falls
          ? ` ${worstRow.key} cae ${pct1(worstRow.pct)}.`
          : ` La región de menor variación es ${worstRow.key} (${pct1(worstRow.pct)}).`;
    }
    certainty = {
      level: "hipotesis",
      label: "Asociación, no causa demostrada",
      detail:
        convergent.length > 0
          ? `Que varias fuentes coincidan en ${listWords(convergent)} es una pista, no una prueba: no hay grupo de comparación ni mediciones de esos factores en las ventas.`
          : "Las explicaciones son tentativas: ningún tema lo reportan a la vez dos tipos de fuente en la región más afectada.",
    };
  } else {
    totalFinding();
    conclusion =
      "Esa pregunta no se puede responder con los datos y documentos disponibles: cubren ventas históricas por marca, región, canal y presentación, y documentos comerciales del mismo período.";
    certainty = { level: "fuera_de_alcance", label: "Fuera de alcance", detail: "Los datos cargados no cubren esa pregunta." };
  }

  if (options.quarterFacts) {
    const qf = options.quarterFacts;
    const qNames = periodNames(qf);
    const tied = qf.ranking.tiedWorst;
    const worstKey = tied.length > 1 ? tied[0]! : qf.ranking.worstRegion;
    const row = qf.byRegion.find((item) => item.key === worstKey);
    if (row) {
      const label = tied.length > 1 ? `empate entre ${listWords(tied)}` : row.key;
      const id = add({
        kind: "dato",
        text:
          `En ${qNames.b.name} (frente a ${qNames.a.name}), ${label} tuvo la mayor caída de las ${qf.byRegion.length} regiones. ` +
          changeText(row.key, row, "venta_neta_cop", qNames),
        calc_ids: ["region_pct", "region_abs"],
        evidence_ids: [],
        formula: changeFormula(row.T1, row.T2, row.pct, "venta_neta_cop", qNames),
      });
      keyFigures.push({
        role: "clave",
        label: `${qNames.b.short}: ${label}`,
        value: pct1(row.pct),
        direction: direction(row.pct),
        compare: `${short(row.T1, "venta_neta_cop")} en ${qNames.a.short} → ${short(row.T2, "venta_neta_cop")} en ${qNames.b.short}`,
        how: changeFormula(row.T1, row.T2, row.pct, "venta_neta_cop", qNames),
        finding_id: id,
        calc_id: "region_pct",
      });
      conclusion += ` En ${qNames.b.name}, la peor región fue ${label} (${pct(row.pct)}).`;
    }
  }

  // Con más de dos trimestres cargados, la comparación A/B no cuenta toda la
  // historia: se añade la serie completa, trimestre a trimestre.
  const series = facts.byQuarter;
  if (series.length > 2 && intent !== "insufficient") {
    const metric: Metric = options.metric ?? "venta_neta_cop";
    const value = (row: (typeof series)[number]) => (metric === "unidades" ? row.unidades : row.venta);
    const change = (row: (typeof series)[number]) => (metric === "unidades" ? row.unitsPct : row.pct);
    const parts = series.map((row) => {
      const delta = change(row);
      const partial = row.complete ? "" : `, ${row.months.length} de 3 meses`;
      return `${row.label}: ${short(value(row), metric)}${delta === null ? "" : ` (${pct(delta)} frente al anterior)`}${partial}`;
    });
    const worstQuarter = series
      .filter((row) => change(row) !== null)
      .sort((a, b) => (change(a) ?? 0) - (change(b) ?? 0))[0];
    add({
      kind: "dato",
      text:
        `Serie trimestral de ${metric === "unidades" ? "unidades" : "ventas netas"} (${scope}): ${parts.join("; ")}.` +
        (worstQuarter && (change(worstQuarter) ?? 0) < 0
          ? ` El peor trimestre frente a su anterior fue ${worstQuarter.label} (${pct(change(worstQuarter))}).`
          : ""),
      calc_ids: ["quarterly"],
      evidence_ids: [],
    });
  }

  return {
    conclusion,
    findings,
    claims,
    causal,
    triangulation,
    key_figures: keyFigures.slice(0, options.quarterFacts ? 4 : 3),
    certainty,
    periods,
  };
}
