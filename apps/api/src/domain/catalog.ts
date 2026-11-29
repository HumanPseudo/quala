import salesJson from "../data/sales.json";
import { brandKeyFor, canonicalForms, foldText, normalizeKey } from "./text";
import type { RawSale } from "./types";

/**
 * Catálogo derivado de los datos, no escrito a mano: agrupa las variantes de
 * `marca` del CSV por clave plegada (sin acentos ni mayúsculas) y elige la
 * forma canónica más frecuente. La única excepción es la forma con tilde
 * preferida del caso Brío, declarada aquí para no perder la grafía del
 * negocio cuando el CSV trae `Brio`/`BRIO`.
 */
const DISPLAY_OVERRIDES: Record<string, string> = { brio: "Brío" };

/** Solo se pliegan las tildes de marcas declaradas en el dataset base (Brío). */
const FOLD_ACCENTS = new Set(Object.keys(DISPLAY_OVERRIDES));

export function foldBrand(value: string): string {
  const key = foldText(value);
  if (FOLD_ACCENTS.has(key)) return key;
  return normalizeKey(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

interface BrandEntry {
  key: string;
  display: string;
  rows: number;
}

const variants = new Map<string, Map<string, number>>();
for (const row of salesJson as RawSale[]) {
  const value = (row.marca ?? "").trim();
  if (!value) continue;
  const key = foldBrand(value);
  const counts = variants.get(key) ?? new Map<string, number>();
  counts.set(value, (counts.get(value) ?? 0) + 1);
  variants.set(key, counts);
}

function preferredDisplay(key: string, counts: Map<string, number>): string {
  if (DISPLAY_OVERRIDES[key]) return DISPLAY_OVERRIDES[key]!;
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? key;
}

export const BRAND_CATALOG: BrandEntry[] = [...variants.entries()]
  .map(([key, counts]) => ({
    key,
    display: preferredDisplay(key, counts),
    rows: [...counts.values()].reduce((sum, count) => sum + count, 0),
  }))
  .sort((a, b) => b.rows - a.rows || a.display.localeCompare(b.display));

export const BRAND_NAMES: string[] = BRAND_CATALOG.map((entry) => entry.display);

const BY_KEY = new Map(BRAND_CATALOG.map((entry) => [entry.key, entry]));

export function canonicalBrand(value: string): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return trimmed;
  const entry = BY_KEY.get(foldBrand(trimmed));
  return entry?.display ?? trimmed;
}

export interface Dimensions {
  brands: string[];
  regions: string[];
  canales: string[];
  presentaciones: string[];
}

type DimensionRow = Pick<RawSale, "marca" | "region" | "canal" | "presentacion">;

function distinct(rows: DimensionRow[], key: "region" | "canal" | "presentacion"): string[] {
  return [...canonicalForms(rows.map((row) => row[key] ?? "")).values()].sort((a, b) => a.localeCompare(b, "es"));
}

/**
 * Regiones, canales y presentaciones salen de los datos, como las marcas: un
 * CSV con otras regiones o canales funciona sin tocar el código ni el prompt.
 */
export function deriveDimensions(rows: DimensionRow[]): Dimensions {
  const brands = new Set<string>();
  const keyOf = brandKeyFor(rows.map((row) => row.marca ?? ""));
  const forms = canonicalForms(rows.map((row) => row.marca ?? ""), keyOf);
  for (const row of rows) {
    if (!row.marca?.trim()) continue;
    const brand = canonicalBrand(row.marca);
    const key = keyOf(row.marca);
    brands.add(BRAND_NAMES.includes(brand) ? brand : (forms.get(key) ?? brand));
  }
  return {
    brands: [...brands].sort((a, b) => a.localeCompare(b, "es")),
    regions: distinct(rows, "region"),
    canales: distinct(rows, "canal"),
    presentaciones: distinct(rows, "presentacion"),
  };
}

export const BASE_DIMENSIONS: Dimensions = deriveDimensions(salesJson as RawSale[]);
