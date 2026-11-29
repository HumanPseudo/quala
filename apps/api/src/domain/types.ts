export type Quarter = "T1" | "T2";

export interface RawSale {
  registro_id: string;
  mes: string;
  marca: string;
  region: string;
  canal: string;
  punto_venta_id: string;
  presentacion: string;
  unidades: string;
  venta_neta_cop: string;
}

export interface CleanSale {
  registro_id: string;
  mes: string;
  marca: string;
  region: string;
  canal: string;
  punto_venta_id: string;
  presentacion: string;
  unidades: number | null;
  venta: number | null;
  quarter: Quarter;
  flags: string[];
}

export interface QuarantineRow {
  registro_id: string;
  reason: string;
  detail: string;
}

export interface QualityIssue {
  code: "A1" | "A2" | "A3" | "A4" | "A5" | "A6" | "A7" | "A8" | "A9" | "A10" | "A11";
  registro_id?: string;
  detail: string;
}

export interface QualityReport {
  raw_rows: number;
  clean_rows: number;
  quarantined: QuarantineRow[];
  issues: QualityIssue[];
  counts: Record<string, number>;
}

export interface PeriodTotals {
  T1: number;
  T2: number;
  abs: number;
  pct: number;
  unitsT1: number;
  unitsT2: number;
  unitsPct: number;
  implicitPriceT1: number;
  implicitPriceT2: number;
  pricePct: number;
}

export interface BreakdownRow {
  key: string;
  T1: number;
  T2: number;
  abs: number;
  pct: number | null;
  unitsT1: number;
  unitsT2: number;
  unitsPct: number | null;
  shareOfDecline: number;
}

export interface MonthlyRow {
  mes: string;
  venta: number;
  unidades: number;
}

export interface QuarterRow {
  /** «2026-T1». */
  key: string;
  year: number;
  n: number;
  label: string;
  months: string[];
  /** Falso si al trimestre le faltan meses en los datos. */
  complete: boolean;
  venta: number;
  unidades: number;
  /** Variación frente al trimestre inmediatamente anterior; null si no hay anterior. */
  pct: number | null;
  unitsPct: number | null;
}

export interface Facts {
  calc_ids: string[];
  dataset_ids: string[];
  months: string[];
  quarter_split: string;
  filters: Record<string, string | null>;
  universe: {
    raw_rows: number;
    clean_rows: number;
    brand: string | null;
    quarters: Quarter[];
    rule: string;
  };
  totals: PeriodTotals;
  byRegion: BreakdownRow[];
  byChannel: BreakdownRow[];
  byPresentation: BreakdownRow[];
  monthly: MonthlyRow[];
  monthlyByRegion: Record<string, MonthlyRow[]>;
  /** Todos los trimestres de calendario cargados, no solo los dos comparados. */
  byQuarter: QuarterRow[];
  decomposition: {
    volumeEffect: number;
    priceMixEffect: number;
    sum: number;
    totalDelta: number;
  };
  ranking: {
    metric: "venta_neta_cop";
    order: string[];
    worstRegion: string | null;
    tiedWorst: string[];
  };
  inference: InferenceResult;
  quality: QualityReport;
  design_flag: false;
}

export interface InferenceRow {
  region: string;
  quarter: Quarter;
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

export interface EvidenceChunk {
  id: string;
  doc: string;
  doc_id: string;
  /** Tipo de fuente elegido al cargar el documento. */
  source: "reporte" | "consumidor" | "canales" | "otro";
  section: string | null;
  region: string | null;
  theme: string;
  text: string;
  security_flag: boolean;
}

export interface DataManifest {
  csv_sha256: string;
  csv_rows: number;
  csv_columns: number;
  bom_detected: boolean;
  source_files: Record<string, { sha256: string; bytes: number }>;
  model: {
    local_file: string;
    local_sha256: string;
    quant: string;
  };
}
