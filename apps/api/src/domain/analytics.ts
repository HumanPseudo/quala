import { inferSales } from "./inference";
import { calendarQuarters } from "./quarters";
import { canonicalBrand } from "./quality";
import { canonicalKey } from "./text";
import type {
  BreakdownRow,
  CleanSale,
  Facts,
  MonthlyRow,
  PeriodTotals,
  QuarterRow,
  QualityReport,
} from "./types";

export interface AnalyticsContext {
  datasetIds?: string[];
  months?: string[];
  quarterSplit?: string;
  /**
   * Filas de todo el período cargado. La comparación A/B puede usar solo una
   * ventana (p. ej. T3 frente a T4), pero la serie trimestral muestra siempre
   * todos los trimestres disponibles.
   */
  seriesRows?: CleanSale[];
}

export interface AnalyticsFilters {
  brand?: string | null;
  region?: string | null;
  canal?: string | null;
  presentacion?: string | null;
}

const QUARTERS = ["T1", "T2"] as const;

function rowsMonths(rows: CleanSale[]): string[] {
  return rows.map((row) => row.mes);
}

function sum(values: number[]): number {
  return values.reduce((acc, value) => acc + value, 0);
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function pctChange(current: number, base: number): number | null {
  return base > 0 ? (current / base - 1) * 100 : null;
}

function aggregate(rows: CleanSale[]): PeriodTotals {
  const t1 = rows.filter((row) => row.quarter === "T1");
  const t2 = rows.filter((row) => row.quarter === "T2");
  const ventaT1 = sum(t1.map((row) => row.venta ?? 0));
  const ventaT2 = sum(t2.map((row) => row.venta ?? 0));
  const unitsT1 = sum(t1.map((row) => row.unidades ?? 0));
  const unitsT2 = sum(t2.map((row) => row.unidades ?? 0));
  const priceT1 = unitsT1 > 0 ? ventaT1 / unitsT1 : 0;
  const priceT2 = unitsT2 > 0 ? ventaT2 / unitsT2 : 0;

  return {
    T1: round(ventaT1, 2),
    T2: round(ventaT2, 2),
    abs: round(ventaT2 - ventaT1, 2),
    pct: round(pctChange(ventaT2, ventaT1) ?? 0, 4),
    unitsT1: round(unitsT1, 2),
    unitsT2: round(unitsT2, 2),
    unitsPct: round(pctChange(unitsT2, unitsT1) ?? 0, 4),
    implicitPriceT1: round(priceT1, 4),
    implicitPriceT2: round(priceT2, 4),
    pricePct: round(pctChange(priceT2, priceT1) ?? 0, 4),
  };
}

function breakdown(
  rows: CleanSale[],
  keyOf: (row: CleanSale) => string,
  netDecline: number,
): BreakdownRow[] {
  const keys = Array.from(new Set(rows.map(keyOf))).sort();
  return keys
    .map((key) => {
      const group = rows.filter((row) => keyOf(row) === key);
      const totals = aggregate(group);
      const share =
        netDecline < 0 && Number.isFinite(totals.abs)
          ? (totals.abs / netDecline) * 100
          : 0;
      return {
        key,
        T1: totals.T1,
        T2: totals.T2,
        abs: totals.abs,
        pct: totals.pct,
        unitsT1: totals.unitsT1,
        unitsT2: totals.unitsT2,
        unitsPct: totals.unitsPct,
        shareOfDecline: round(share, 2),
      };
    })
    .sort((a, b) => a.T1 - b.T1 || a.key.localeCompare(b.key));
}

function monthly(rows: CleanSale[]): MonthlyRow[] {
  const months = Array.from(new Set(rows.map((row) => row.mes))).sort();
  return months.map((mes) => {
    const group = rows.filter((row) => row.mes === mes);
    return {
      mes,
      venta: round(sum(group.map((row) => row.venta ?? 0)), 2),
      unidades: round(sum(group.map((row) => row.unidades ?? 0)), 2),
    };
  });
}

function quarterly(rows: CleanSale[]): QuarterRow[] {
  const out: QuarterRow[] = [];
  const change = (current: number, base: number) => {
    const value = pctChange(current, base);
    return value === null ? null : round(value, 4);
  };
  for (const quarter of calendarQuarters(rows.map((row) => row.mes))) {
    const group = rows.filter((row) => quarter.months.includes(row.mes));
    const venta = sum(group.map((row) => row.venta ?? 0));
    const unidades = sum(group.map((row) => row.unidades ?? 0));
    const previous = out[out.length - 1];
    const consecutive = previous !== undefined &&
      previous.year * 4 + previous.n + 1 === quarter.year * 4 + quarter.n;
    out.push({
      key: `${quarter.year}-T${quarter.n}`,
      year: quarter.year,
      n: quarter.n,
      label: quarter.label,
      months: quarter.months,
      complete: quarter.months.length === 3,
      venta: round(venta, 2),
      unidades: round(unidades, 2),
      pct: consecutive && previous ? change(venta, previous.venta) : null,
      unitsPct: consecutive && previous ? change(unidades, previous.unidades) : null,
    });
  }
  return out;
}

export function computeFacts(
  clean: CleanSale[],
  quality: QualityReport,
  filters: AnalyticsFilters = {},
  context: AnalyticsContext = {},
): Facts {
  const datasetIds = context.datasetIds ?? ["default"];
  const months = context.months ?? [...new Set(rowsMonths(clean))].sort();
  const quarterSplit = context.quarterSplit ?? months[Math.floor(months.length / 2) - 1] ?? "2026-03";
  // Sin filtro de marca se analiza el universo completo del CSV. Cualquier
  // marca del catálogo (o de un CSV cargado) puede filtrarse por nombre.
  const brand = filters.brand ? canonicalBrand(filters.brand) : null;
  const sameKey = (value: string, wanted: string) => canonicalKey(value) === canonicalKey(wanted);
  const inScope = (row: CleanSale) =>
    (brand === null || canonicalBrand(row.marca) === brand) &&
    (!filters.region || sameKey(row.region, filters.region)) &&
    (!filters.canal || sameKey(row.canal, filters.canal)) &&
    (!filters.presentacion || sameKey(row.presentacion, filters.presentacion));
  const scoped = clean.filter(inScope);

  const totals = aggregate(scoped);
  const byRegion = breakdown(scoped, (row) => row.region, totals.abs);
  const ranked = [...byRegion]
    .filter((row) => row.pct !== null)
    .sort((a, b) => (a.pct! - b.pct!) || (a.abs - b.abs) || a.key.localeCompare(b.key));
  // Se informan todos los períodos empatados dentro de 0,005 pp.
  const tiedWorst = ranked.length > 0
    ? ranked.filter((row) => Math.abs(row.pct! - ranked[0]!.pct!) < 0.005).map((row) => row.key)
    : [];

  const t1Rows = scoped.filter((row) => row.quarter === "T1");
  const t2Rows = scoped.filter((row) => row.quarter === "T2");
  const unitsT1 = sum(t1Rows.map((row) => row.unidades ?? 0));
  const unitsT2 = sum(t2Rows.map((row) => row.unidades ?? 0));
  const priceT1 = unitsT1 > 0 ? totals.T1 / unitsT1 : 0;
  const priceT2 = unitsT2 > 0 ? totals.T2 / unitsT2 : 0;
  const volumeEffect = (unitsT2 - unitsT1) * priceT1;
  const priceMixEffect = unitsT2 * (priceT2 - priceT1);

  const monthlyByRegion: Record<string, MonthlyRow[]> = {};
  for (const region of [...new Set(scoped.map((row) => row.region))].sort()) {
    const regionRows = scoped.filter((row) => row.region === region);
    if (regionRows.length > 0) monthlyByRegion[region] = monthly(regionRows);
  }

  return {
    calc_ids: [
      "dataset_range",
      "total",
      "region_pct",
      "region_abs",
      "channel",
      "presentation",
      "monthly",
      "monthly_region",
      "quarterly",
      "decomposition",
      "decline_share",
      "inference_ci",
      "quality",
    ],
    dataset_ids: [...datasetIds],
    months: [...months],
    quarter_split: quarterSplit,
    filters: {
      brand,
      region: filters.region ?? null,
      canal: filters.canal ?? null,
      presentacion: filters.presentacion ?? null,
    },
    universe: {
      raw_rows: quality.raw_rows,
      clean_rows: scoped.length,
      brand,
      quarters: [...QUARTERS],
      rule: "A1-A9: dedup, meses válidos, venta numérica, sin negativos, marca/whitespace normalizados",
    },
    totals,
    byRegion,
    byChannel: breakdown(scoped, (row) => row.canal, totals.abs),
    byPresentation: breakdown(scoped, (row) => row.presentacion, totals.abs),
    monthly: monthly(scoped),
    monthlyByRegion,
    byQuarter: quarterly((context.seriesRows ?? clean).filter(inScope)),
    decomposition: {
      volumeEffect: round(volumeEffect, 2),
      priceMixEffect: round(priceMixEffect, 2),
      sum: round(volumeEffect + priceMixEffect, 2),
      totalDelta: totals.abs,
    },
    ranking: {
      metric: "venta_neta_cop",
      order: ranked.map((row) => row.key),
      worstRegion: ranked[0]?.key ?? null,
      tiedWorst,
    },
    inference: inferSales(scoped),
    quality,
    design_flag: false,
  };
}
