import { BRAND_NAMES, canonicalBrand } from "./catalog";
import { brandKeyFor, canonicalForms, canonicalKey, normalizeKey } from "./text";
import type {
  CleanSale,
  QualityIssue,
  QualityReport,
  QuarantineRow,
  RawSale,
} from "./types";

export { canonicalBrand } from "./catalog";

const DEFAULT_MONTHS = new Set(
  Array.from({ length: 6 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`),
);
const DEFAULT_QUARTER_SPLIT = "2026-03";

const CATEGORICAL = [
  "registro_id",
  "mes",
  "marca",
  "region",
  "canal",
  "punto_venta_id",
  "presentacion",
] as const;

/** Acepta decimal y separador de miles con punto; rechaza «0x10», «1e6» y «1.200,5». */
function parseNumber(value: string): number | null {
  const clean = normalizeKey(value);
  if (clean === "" || /^(N\/D|N\/A)$/i.test(clean)) return null;
  if (/^[+-]?\d{1,3}(?:\.\d{3})+$/.test(clean)) return Number(clean.replace(/\./g, ""));
  if (!/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(clean)) return null;
  const parsed = Number(clean);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * `2026-1` se normaliza al cargar el CSV (`datasets.ts`); aquí solo se limpian
 * caracteres invisibles para no reescribir meses mal formados que deben ir a
 * cuarentena en el análisis directo de filas crudas.
 */
function normalizeMonth(value: string): string {
  return normalizeKey(value);
}

export function normalizeSales(
  raw: RawSale[],
  options: {
    bomDetected?: boolean;
    allowedMonths?: Set<string>;
    quarterSplit?: string;
  } = {},
): { clean: CleanSale[]; report: QualityReport } {
  const allowedMonths = options.allowedMonths ?? DEFAULT_MONTHS;
  const quarterSplit = options.quarterSplit ?? DEFAULT_QUARTER_SPLIT;
  const clean: CleanSale[] = [];
  const quarantined: QuarantineRow[] = [];
  const issues: QualityIssue[] = [];
  const byId = new Map<string, number>();
  const seenBrandVariants = new Set<string>();
  // «Caribe», «caribe» y «CARIBE» son la misma región: se unifica a la forma más usada.
  const raws = raw as unknown as Array<Record<string, string>>;
  const brandKey = brandKeyFor(raws.map((row) => row.marca ?? ""));
  const forms = {
    region: canonicalForms(raws.map((row) => row.region ?? "")),
    canal: canonicalForms(raws.map((row) => row.canal ?? "")),
    presentacion: canonicalForms(raws.map((row) => row.presentacion ?? "")),
    marca: canonicalForms(raws.map((row) => row.marca ?? ""), brandKey),
  };
  const reportedVariants = new Set<string>();
  const unify = (field: keyof typeof forms, value: string, registroId: string, flags: string[]) => {
    const canonical = forms[field].get(canonicalKey(value)) ?? value;
    if (canonical !== value) {
      flags.push("A10");
      const key = `${field}:${value}`;
      if (!reportedVariants.has(key)) {
        reportedVariants.add(key);
        issues.push({ code: "A10", registro_id: registroId, detail: `${field} «${value}» unificada como «${canonical}»` });
      }
    }
    return canonical;
  };

  for (const row of raw) {
    const original = row as unknown as Record<string, string>;
    const trimmed: Record<string, string> = {};
    const whitespaceFields: string[] = [];

    for (const field of CATEGORICAL) {
      const value = normalizeKey(original[field] ?? "");
      trimmed[field] = value.trim();
      if (value !== (original[field] ?? "")) whitespaceFields.push(field);
    }

    const registroId = trimmed.registro_id ?? "";
    const flags: string[] = [];
    trimmed.mes = normalizeMonth(trimmed.mes ?? "");

    if (!registroId) {
      const detail = "registro_id vacío; fila sin identificador";
      issues.push({ code: "A11", detail });
      quarantined.push({ registro_id: "", reason: "A11", detail });
      continue;
    }

    const venta = parseNumber(row.venta_neta_cop ?? "");
    const unidades = parseNumber(row.unidades ?? "");
    if (venta === null) {
      const detail = `venta_neta_cop no numérica: ${(row.venta_neta_cop ?? "").trim() || "(vacío)"}`;
      issues.push({ code: "A3", registro_id: registroId, detail });
      quarantined.push({ registro_id: registroId, reason: "A3", detail });
      continue;
    }

    const candidate: CleanSale = {
      registro_id: registroId,
      mes: trimmed.mes ?? "",
      marca: "",
      region: unify("region", trimmed.region ?? "", registroId, flags),
      canal: unify("canal", trimmed.canal ?? "", registroId, flags),
      punto_venta_id: trimmed.punto_venta_id ?? "",
      presentacion: unify("presentacion", trimmed.presentacion ?? "", registroId, flags),
      unidades,
      venta,
      quarter: (trimmed.mes ?? "") <= quarterSplit ? "T1" : "T2",
      flags,
    };

    if (!allowedMonths.has(trimmed.mes ?? "")) {
      const detail = `mes fuera de convenio: ${trimmed.mes ?? "(vacío)"}`;
      issues.push({ code: "A2", registro_id: registroId, detail });
      quarantined.push({ registro_id: registroId, reason: "A2", detail });
      continue;
    }

    const rawBrand = trimmed.marca ?? "";
    const catalogBrand = canonicalBrand(rawBrand);
    const brand = BRAND_NAMES.includes(catalogBrand)
      ? catalogBrand
      : (forms.marca.get(brandKey(rawBrand)) ?? catalogBrand);
    candidate.marca = brand;
    if (brand !== rawBrand) {
      flags.push("A5");
      if (!seenBrandVariants.has(brand)) {
        seenBrandVariants.add(brand);
        issues.push({
          code: "A5",
          registro_id: registroId,
          detail: `marca ${rawBrand} normalizada a ${brand}`,
        });
      }
    }

    if (whitespaceFields.length > 0) {
      const code: QualityIssue["code"] = whitespaceFields.includes("region") ? "A6" : "A7";
      flags.push(code);
      issues.push({
        code,
        registro_id: registroId,
        detail: `whitespace recortado en: ${whitespaceFields.join(", ")}`,
      });
    }

    if (unidades === null) {
      flags.push("A8");
      issues.push({
        code: "A8",
        registro_id: registroId,
        detail: "unidades faltante; se conserva para COP y se excluye de análisis de unidades",
      });
    }

    // Un ID repetido es una corrección contable: manda la última fila.
    const previous = byId.get(registroId);
    if (previous !== undefined) {
      if (!flags.includes("A1")) {
        flags.push("A1");
        issues.push({
          code: "A1",
          registro_id: registroId,
          detail: "registro_id duplicado; se conserva la última ocurrencia",
        });
        quarantined.push({
          registro_id: registroId,
          reason: "A1",
          detail: "registro_id duplicado; se conserva la última ocurrencia",
        });
      }
      continue;
    }
    byId.set(registroId, clean.length);
    clean.push(candidate);
  }

  if (options.bomDetected !== false) {
    issues.push({
      code: "A9",
      detail: "BOM UTF-8 eliminado en la ingesta (encoding utf-8-sig)",
    });
  }

  const counts: Record<string, number> = {};
  for (const issue of issues) {
    counts[issue.code] = (counts[issue.code] ?? 0) + 1;
  }
  for (const code of ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "A10", "A11"]) {
    counts[code] ??= 0;
  }

  return {
    clean,
    report: { raw_rows: raw.length, clean_rows: clean.length, quarantined, issues, counts },
  };
}
