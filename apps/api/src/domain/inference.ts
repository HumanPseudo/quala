import type { CleanSale } from "./types";

export interface InferenceRow {
  region: string;
  quarter: "T1" | "T2";
  n: number;
  mean: number;
  ci95: [number, number];
}

export interface InferenceResult {
  method: "bootstrap_percentile";
  resamples: number;
  seed: number;
  byRegion: InferenceRow[];
  caveat: string;
}

const RESAMPLES = 1000;
const SEED = 20260630;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function percentile(sorted: number[], p: number): number {
  const position = (sorted.length - 1) * p;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  const weight = position - low;
  const lower = sorted[low] ?? 0;
  const upper = sorted[high] ?? lower;
  return lower + (upper - lower) * weight;
}

/**
 * Bootstrap percentil sobre transacciones individuales. Es inferencia
 * descriptiva del período observado: NO estima la población de compradores
 * ni corrige el muestreo por conveniencia de la investigación cualitativa.
 */
export function inferSales(rows: CleanSale[]): InferenceResult {
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    if (row.venta === null || (row.quarter !== "T1" && row.quarter !== "T2")) continue;
    const key = `${row.region}|${row.quarter}`;
    const values = groups.get(key) ?? [];
    values.push(row.venta);
    groups.set(key, values);
  }

  const byRegion: InferenceRow[] = [];
  for (const [key, values] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (values.length < 2) continue;
    const [region, quarter] = key.split("|") as [string, "T1" | "T2"];
    const random = mulberry32(SEED);
    const means: number[] = [];
    for (let resample = 0; resample < RESAMPLES; resample += 1) {
      let total = 0;
      for (let index = 0; index < values.length; index += 1) {
        total += values[Math.floor(random() * values.length)] ?? 0;
      }
      means.push(total / values.length);
    }
    means.sort((a, b) => a - b);
    const mean = values.reduce((acc, value) => acc + value, 0) / values.length;
    byRegion.push({
      region,
      quarter,
      n: values.length,
      mean: round(mean, 2),
      ci95: [round(percentile(means, 0.025), 2), round(percentile(means, 0.975), 2)],
    });
  }

  return {
    method: "bootstrap_percentile",
    resamples: RESAMPLES,
    seed: SEED,
    byRegion,
    caveat:
      "Intervalos bootstrap sobre transacciones observadas en el período; no estiman población de compradores ni respaldan causalidad.",
  };
}
