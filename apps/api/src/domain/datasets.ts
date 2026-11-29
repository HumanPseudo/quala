import { describePeriod } from "./periods";
import salesJson from "../data/sales.json";
import manifestJson from "../data/manifest.json";
import { parseCsv, sha256Hex } from "./csv";
import { DataContractError } from "./errors";
import { canonicalBrand } from "./quality";
import { normalizeKey } from "./text";
import type { DataManifest, RawSale } from "./types";

export interface DatasetEnv {
  DB?: D1Database;
}

export interface DatasetMeta {
  id: string;
  name: string;
  sha256: string;
  rowCount: number;
  columnsCount: number;
  bomDetected: boolean;
  createdAt: string;
  minMonth: string;
  maxMonth: string;
  quarterSplit: string;
  months: string[];
  builtIn: boolean;
}

export interface MonthConflict {
  month: string;
  datasetId: string;
  datasetName: string;
}

export interface UploadPreview {
  valid: boolean;
  name: string;
  sha256: string;
  rowCount: number;
  columnsCount: number;
  bomDetected: boolean;
  months: string[];
  minMonth: string;
  maxMonth: string;
  quarterSplit: string;
  brandCounts: Record<string, number>;
  errors: string[];
  /** Avisos que no impiden guardar: filas que irán a cuarentena, periodos desiguales. */
  warnings: string[];
  conflicts: MonthConflict[];
  idConflicts: string[];
  duplicateOf: string | null;
}

export interface AddDatasetResult {
  status: "created" | "invalid" | "duplicate";
  preview: UploadPreview;
  dataset: DatasetMeta | null;
}

export interface SelectedData {
  rows: RawSale[];
  months: string[];
  quarterSplit: string;
  bomDetected: boolean;
  datasets: DatasetMeta[];
}

const manifest = manifestJson as DataManifest;
const defaultRows = salesJson as RawSale[];
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export const DEFAULT_DATASET_ID = "default";

/**
 * `validateUpload` vuelve a leer todas las filas guardadas para detectar IDs
 * repetidos. Sin tope, un único CSV pequeño obligaba a parsear todo el corpus
 * acumulado en cada validación.
 */
export const MAX_DATASETS = 50;
export const MAX_TOTAL_DATASET_ROWS = 100_000;

export const DEFAULT_DATASET: DatasetMeta = {
  id: DEFAULT_DATASET_ID,
  name: "Dataset 2026 H1 (incluido)",
  sha256: manifest.csv_sha256,
  rowCount: manifest.csv_rows,
  columnsCount: manifest.csv_columns,
  bomDetected: manifest.bom_detected,
  createdAt: "2026-01-01T00:00:00.000Z",
  minMonth: "2026-01",
  maxMonth: "2026-06",
  quarterSplit: "2026-03",
  months: ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"],
  builtIn: true,
};

interface DatasetRow {
  id: string;
  name: string;
  sha256: string;
  row_count: number;
  columns_count: number;
  bom_detected: number;
  created_at: string;
  min_month: string;
  max_month: string;
  quarter_split: string;
}

async function all<T>(db: D1Database, sql: string, values: unknown[] = []): Promise<T[]> {
  const result = await db.prepare(sql).bind(...values).all<T>();
  return result.results ?? [];
}

function toMeta(row: DatasetRow, months: string[]): DatasetMeta {
  return {
    id: row.id,
    name: row.name,
    sha256: row.sha256,
    rowCount: row.row_count,
    columnsCount: row.columns_count,
    bomDetected: row.bom_detected === 1,
    createdAt: row.created_at,
    minMonth: row.min_month,
    maxMonth: row.max_month,
    quarterSplit: row.quarter_split,
    months,
    builtIn: row.id === DEFAULT_DATASET_ID,
  };
}

export async function listDatasets(env: DatasetEnv): Promise<DatasetMeta[]> {
  if (!env.DB) return [{ ...DEFAULT_DATASET, months: [...DEFAULT_DATASET.months] }];

  const rows = await all<DatasetRow>(
    env.DB,
    `SELECT id, name, sha256, row_count, columns_count, bom_detected,
            created_at, min_month, max_month, quarter_split
     FROM datasets ORDER BY created_at, id`,
  );
  const monthRows = await all<{ dataset_id: string; month: string }>(
    env.DB,
    "SELECT dataset_id, month FROM dataset_months ORDER BY month",
  );
  const monthsByDataset = new Map<string, string[]>();
  for (const item of monthRows) {
    const list = monthsByDataset.get(item.dataset_id) ?? [];
    list.push(item.month);
    monthsByDataset.set(item.dataset_id, list);
  }

  return rows.map((row) => toMeta(row, monthsByDataset.get(row.id) ?? []));
}

export async function getDatasetRows(env: DatasetEnv, id: string): Promise<RawSale[]> {
  if (id === DEFAULT_DATASET_ID) return defaultRows;
  if (!env.DB) throw new DataContractError(`Dataset ${id} no disponible sin base de datos`);
  const row = await env.DB.prepare("SELECT rows_json FROM datasets WHERE id = ?")
    .bind(id)
    .first<{ rows_json: string }>();
  if (!row) throw new DataContractError(`Dataset no encontrado: ${id}`);
  return JSON.parse(row.rows_json) as RawSale[];
}

/**
 * Corte entre T1 y T2: el último mes de T1. Lo elige el analista; si no lo
 * indica se propone la mitad. Periodos de distinta duración se permiten con
 * aviso, porque la comparación de totales deja de ser homogénea.
 */
function splitMonths(
  months: string[],
  requested?: string | null,
): { quarterSplit: string; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (months.length < 2) {
    errors.push("El archivo necesita al menos dos meses válidos: uno para el período de partida y otro para compararlo");
    return { quarterSplit: "", errors, warnings };
  }
  let index = Math.max(0, Math.floor(months.length / 2) - 1);
  if (requested) {
    const chosen = months.indexOf(requested);
    if (chosen < 0 || chosen === months.length - 1) {
      errors.push(`El primer período no puede terminar en ${describePeriod([requested]).name}: elige un mes del archivo que no sea el último`);
    } else {
      index = chosen;
    }
  }
  const t1 = index + 1;
  const t2 = months.length - t1;
  if (t1 !== t2) {
    const a = describePeriod(months.slice(0, t1)).name;
    const b = describePeriod(months.slice(t1)).name;
    warnings.push(
      `Se compara ${a} (${t1} ${t1 === 1 ? "mes" : "meses"}) con ${b} (${t2} ${t2 === 1 ? "mes" : "meses"}): al tener distinta duración, la comparación de totales no será pareja`,
    );
  }
  return { quarterSplit: months[index]!, errors, warnings };
}

export function normalizeDatasetIds(ids: string[] | null | undefined): string[] {
  const cleaned = (ids ?? [])
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  return [...new Set(cleaned)];
}

export async function loadSelectedData(
  env: DatasetEnv,
  ids: string[] | null | undefined,
): Promise<SelectedData> {
  const available = await listDatasets(env);
  const requested = normalizeDatasetIds(ids);
  const datasetIds = requested.length > 0 ? requested : available.map((meta) => meta.id);
  if (datasetIds.length === 0) {
    throw new DataContractError("No hay datasets cargados: sube un CSV de ventas para empezar");
  }
  const byId = new Map(available.map((meta) => [meta.id, meta]));
  const unknown = datasetIds.filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    throw new DataContractError(`Dataset no encontrado: ${unknown.join(", ")}`);
  }
  const datasets = datasetIds.map((id) => byId.get(id)!);
  const single = datasets.length === 1 ? datasets[0]! : null;
  const claims = datasets.flatMap((meta) => meta.months);
  const invalidMonths = claims.filter((month) => !MONTH_RE.test(month));
  const normalizedMonths = claims.map((month) => /^(\d{4})-(\d{1,2})$/.exec(month) && Number(month.slice(5)) >= 1 && Number(month.slice(5)) <= 12
    ? `${month.slice(0, 5)}${month.slice(5).padStart(2, "0")}`
    : month);
  if (invalidMonths.length > 0 && normalizedMonths.some((month) => !MONTH_RE.test(month))) {
    throw new DataContractError(`Meses inválidos en los datasets: ${invalidMonths.join(", ")}`);
  }
  const months = [...new Set(normalizedMonths)].sort();
  if (months.length !== normalizedMonths.length) {
    throw new DataContractError("Los datasets seleccionados tienen meses solapados");
  }
  // Un solo dataset conserva el corte elegido al cargarlo; varios, la mitad de la unión.
  const { quarterSplit, errors } = single?.quarterSplit
    ? { quarterSplit: single.quarterSplit, errors: [] }
    : splitMonths(months);
  if (errors.length > 0) throw new DataContractError(errors.join(" "));

  const payloads = await Promise.all(datasets.map((meta) => getDatasetRows(env, meta.id)));
  const rows = payloads.flat();

  return {
    rows,
    months,
    quarterSplit,
    bomDetected: datasets.some((meta) => meta.bomDetected),
    datasets,
  };
}

function monthAfter(month: string): string {
  const total = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

export async function validateUpload(
  env: DatasetEnv,
  csv: string,
  name?: string,
  quarterSplit?: string | null,
): Promise<UploadPreview> {
  const cleanName = (name ?? "").trim().slice(0, 80) || "CSV cargado";
  const errors: string[] = [];
  let parsed: ReturnType<typeof parseCsv>;
  let sha256: string;

  try {
    parsed = parseCsv(csv);
  } catch (error) {
    throw new DataContractError((error as Error).message);
  }
  sha256 = await sha256Hex(csv);

  // Las filas con mes inválido no bloquean la carga: la regla A2 las pone en
  // cuarentena al analizar, igual que en el dataset incluido.
  const warnings: string[] = [];
  const normalizedRows = parsed.rows.map((row) => ({
    ...row,
    mes: /^(\d{4})-(\d{1,2})$/.exec(row.mes.trim()) && Number(row.mes.trim().slice(5)) >= 1 && Number(row.mes.trim().slice(5)) <= 12
      ? `${row.mes.trim().slice(0, 5)}${row.mes.trim().slice(5).padStart(2, "0")}`
      : row.mes.trim(),
  }));
  const allMonths = [...new Set(normalizedRows.map((row) => row.mes))].sort();
  const months = allMonths.filter((month) => MONTH_RE.test(month));
  const invalid = allMonths.filter((month) => !MONTH_RE.test(month));
  if (invalid.length > 0) {
    const count = parsed.rows.filter((row) => !MONTH_RE.test(row.mes.trim())).length;
    warnings.push(
      `${count} ${count === 1 ? "fila" : "filas"} con mes inválido (${invalid.map((m) => m || "vacío").join(", ")}) ` +
        `${count === 1 ? "se dejará" : "se dejarán"} fuera del análisis`,
    );
  }
  // Un mes faltante en medio deja ese período incompleto sin que se note en los totales.
  const gaps: string[] = [];
  for (let i = 1; i < months.length; i += 1) {
    const prev = months[i - 1]!;
    let next = monthAfter(prev);
    while (next < months[i]!) { gaps.push(next); next = monthAfter(next); }
  }
  if (gaps.length > 0) {
    warnings.push(`Faltan meses en medio del archivo (${gaps.map((m) => describePeriod([m]).name).join(", ")}): el período que los incluye queda incompleto`);
  }
  if (parsed.rows.every((row) => Number(row.venta_neta_cop.trim() || "0") === 0 || Number.isNaN(Number(row.venta_neta_cop.trim())))) {
    errors.push("Todas las ventas son 0 o no son números: no hay nada que comparar");
  }
  const split = splitMonths(months, quarterSplit);
  const splitPoint = split.quarterSplit;
  errors.push(...split.errors);
  warnings.push(...split.warnings);

  const brandCounts: Record<string, number> = {};
  for (const row of parsed.rows) {
    const brand = canonicalBrand(row.marca.trim());
    brandCounts[brand] = (brandCounts[brand] ?? 0) + 1;
  }
  if (!Object.values(brandCounts).some((count) => count > 0)) {
    errors.push("El CSV no contiene filas con marca; el análisis no tendría universo válido");
  }

  const available = await listDatasets(env);
  const duplicateOf = available.find((meta) => meta.sha256 === sha256)?.id ?? null;
  if (duplicateOf) errors.push(`Este CSV ya está registrado como ${duplicateOf}`);

  const storedRows = available.reduce((sum, meta) => sum + meta.rowCount, 0);
  const overCapacity =
    available.length >= MAX_DATASETS || storedRows + parsed.rows.length > MAX_TOTAL_DATASET_ROWS;
  if (overCapacity) {
    errors.push(
      `Límite de la demo alcanzado: ${MAX_DATASETS} datasets y ${MAX_TOTAL_DATASET_ROWS} filas; elimina uno antes de cargar otro`,
    );
  }

  const conflicts: MonthConflict[] = [];
  const usedIds = new Set<string>();
  if (!overCapacity) {
    for (const meta of available) {
      for (const month of meta.months) {
        if (months.includes(month)) {
          conflicts.push({ month, datasetId: meta.id, datasetName: meta.name });
        }
      }
      const rows = await getDatasetRows(env, meta.id);
      for (const row of rows) usedIds.add(normalizeKey(row.registro_id));
    }
  }

  // Invisibles, NFKC y guiones tipográficos no deben permitir esquivar la
  // detección de duplicados: el CSV puede traer «R\u200b-01» o «R−01».
  const incomingIds = new Set(
    parsed.rows.map((row) => normalizeKey(row.registro_id)).filter((id) => id.length > 0),
  );
  const idConflicts = [...incomingIds].filter((id) => usedIds.has(id)).sort();

  return {
    valid: errors.length === 0 && conflicts.length === 0 && idConflicts.length === 0,
    name: cleanName,
    sha256,
    rowCount: parsed.rows.length,
    columnsCount: parsed.columns.length,
    bomDetected: parsed.bomDetected,
    months,
    minMonth: months[0] ?? "",
    maxMonth: months[months.length - 1] ?? "",
    quarterSplit: splitPoint,
    brandCounts,
    errors,
    warnings,
    conflicts,
    idConflicts,
    duplicateOf,
  };
}

export async function addDataset(
  env: DatasetEnv,
  csv: string,
  name?: string,
  quarterSplit?: string | null,
): Promise<AddDatasetResult> {
  const preview = await validateUpload(env, csv, name, quarterSplit);
  if (preview.duplicateOf) {
    const dataset = (await listDatasets(env)).find((meta) => meta.id === preview.duplicateOf) ?? null;
    return { status: "duplicate", preview, dataset };
  }
  if (!preview.valid) return { status: "invalid", preview, dataset: null };
  if (!env.DB) throw new DataContractError("DB no configurada; no se puede guardar el CSV");

  const parsed = parseCsv(csv);
  const normalizedRows = parsed.rows.map((row) => ({
    ...row,
    mes: /^(\d{4})-(\d{1,2})$/.exec(row.mes.trim()) && Number(row.mes.trim().slice(5)) >= 1 && Number(row.mes.trim().slice(5)) <= 12
      ? `${row.mes.trim().slice(0, 5)}${row.mes.trim().slice(5).padStart(2, "0")}`
      : row.mes.trim(),
  }));
  const id = `ds_${crypto.randomUUID().slice(0, 8)}`;
  const statements = [
    env.DB.prepare(
      `INSERT INTO datasets (
        id, name, sha256, row_count, columns_count, bom_detected,
        created_at, min_month, max_month, quarter_split, rows_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      preview.name,
      preview.sha256,
      preview.rowCount,
      preview.columnsCount,
      preview.bomDetected ? 1 : 0,
      new Date().toISOString(),
      preview.minMonth,
      preview.maxMonth,
      preview.quarterSplit,
      JSON.stringify(normalizedRows),
    ),
    ...preview.months.map((month) =>
      env.DB!.prepare("INSERT INTO dataset_months (month, dataset_id) VALUES (?, ?)").bind(
        month,
        id,
      ),
    ),
  ];

  try {
    await env.DB.batch(statements);
  } catch (error) {
    return {
      status: "invalid",
      preview: {
        ...preview,
        valid: false,
        errors: [...preview.errors, `No se pudo guardar: ${(error as Error).message}`],
      },
      dataset: null,
    };
  }

  const dataset = (await listDatasets(env)).find((meta) => meta.id === id) ?? null;
  return { status: "created", preview, dataset };
}

export async function deleteDataset(env: DatasetEnv, id: string): Promise<boolean> {
  if (!env.DB) return false;
  const result = await env.DB.prepare("DELETE FROM datasets WHERE id = ?").bind(id).run();
  return (result.meta?.changes ?? 0) > 0;
}
