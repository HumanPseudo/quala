import { foldText } from "./text";
import type { RawSale } from "./types";

export const EXPECTED_COLUMNS = [
  "registro_id",
  "mes",
  "marca",
  "region",
  "canal",
  "punto_venta_id",
  "presentacion",
  "unidades",
  "venta_neta_cop",
] as const;

export interface ParsedCsv {
  columns: string[];
  rows: RawSale[];
  bomDetected: boolean;
}

function splitRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let started = false;

  const pushField = () => {
    record.push(field);
    field = "";
  };
  const pushRecord = () => {
    pushField();
    records.push(record);
    record = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? "";
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field === "") {
      quoted = true;
      started = true;
    } else if (char === ",") {
      pushField();
      started = true;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      if (started || field !== "") {
        pushRecord();
        started = false;
      }
    } else {
      field += char;
      started = true;
    }
  }
  if (quoted) throw new Error("CSV inválido: comilla sin cerrar");
  if (started || field !== "") pushRecord();
  return records;
}

export function parseCsv(text: string): ParsedCsv {
  const bomDetected = text.startsWith("\uFEFF");
  const records = splitRecords(bomDetected ? text.slice(1) : text).filter(
    (record) => record.some((field) => field.trim() !== ""),
  );
  if (records.length < 2) throw new Error("El CSV debe tener encabezado y al menos una fila");

  const header = records[0] ?? [];
  if (header.length === 1 && header[0]!.includes(";")) {
    throw new Error(
      "El archivo separa las columnas con punto y coma (;). Guárdalo como «CSV delimitado por comas» y vuelve a cargarlo",
    );
  }
  // «Región», «MES» o « unidades » valen igual que region, mes y unidades; el orden no importa.
  const normalized = header.map((column) => foldText(column).replace(/[\s-]+/g, "_"));
  const missing = EXPECTED_COLUMNS.filter((column) => !normalized.includes(column));
  const extra = header.filter((_, index) => !(EXPECTED_COLUMNS as readonly string[]).includes(normalized[index]!));
  if (missing.length > 0 || extra.length > 0) {
    const problems = [
      missing.length ? `Faltan columnas: ${missing.join(", ")}` : "",
      extra.length ? `Sobran columnas: ${extra.map((c) => c.trim() || "(vacía)").join(", ")}` : "",
    ].filter(Boolean).join(". ");
    throw new Error(`${problems}. Se esperan estas ${EXPECTED_COLUMNS.length}: ${EXPECTED_COLUMNS.join(", ")}`);
  }
  const position = EXPECTED_COLUMNS.map((column) => normalized.indexOf(column));
  const columns = [...EXPECTED_COLUMNS] as string[];

  const rows: RawSale[] = records.slice(1).map((record, index) => {
    if (record.length !== EXPECTED_COLUMNS.length) {
      throw new Error(
        `Fila ${index + 2} inválida: se esperaban ${EXPECTED_COLUMNS.length} campos, hay ${record.length}`,
      );
    }
    const row = {} as Record<string, string>;
    EXPECTED_COLUMNS.forEach((column, columnIndex) => {
      row[column] = record[position[columnIndex]!] ?? "";
    });
    return row as unknown as RawSale;
  });

  return { columns, rows, bomDetected };
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
