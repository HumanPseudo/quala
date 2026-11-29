import { describe, expect, it } from "vitest";
import golden from "./golden.json";
import manifestJson from "../src/data/manifest.json";
import salesJson from "../src/data/sales.json";
import { computeFacts } from "../src/domain/analytics";
import { normalizeSales } from "../src/domain/quality";
import type { DataManifest, RawSale } from "../src/domain/types";

const manifest = manifestJson as DataManifest;
const rawSales = salesJson as RawSale[];
const { clean, report } = normalizeSales(rawSales, { bomDetected: manifest.bom_detected });
const facts = computeFacts(clean, report, { brand: "Brío" });

describe("contrato y golden dataset", () => {
  it("mantiene hash, filas, columnas y BOM del CSV", () => {
    expect(manifest.csv_sha256).toBe(golden.csv_sha256);
    expect(manifest.csv_rows).toBe(golden.raw_rows);
    expect(manifest.csv_columns).toBe(9);
    expect(manifest.bom_detected).toBe(true);
    expect(rawSales).toHaveLength(4000);
    expect(Object.keys(rawSales[0] ?? {})).toHaveLength(9);
  });

  it("aplica las reglas de calidad A1–A11 con efectos verificables", () => {
    expect(report.clean_rows).toBe(golden.clean_rows);
    expect(report.counts).toMatchObject({
      A1: 1, A2: 1, A3: 1, A4: 0, A5: 1, A6: 1, A7: 1, A8: 1, A9: 1,
    });
    expect(report.quarantined.map((row) => row.registro_id).sort()).toEqual([
      "V01999", "V03997", "V03999",
    ]);
    // A4: las negativas son devoluciones reales y se conservan.
    expect(clean.find((row) => row.registro_id === "V03998")?.venta).toBe(-1000000);
    expect(clean.find((row) => row.registro_id === "V00667")?.marca).toBe("Brío");
    expect(clean.find((row) => row.registro_id === "V02929")?.region).toBe("Sur");
    expect(clean.filter((row) => row.marca === "Brío")).toHaveLength(786);
    expect(clean.filter((row) => row.marca !== "Brío")).toHaveLength(3211);
  });

  it("reproduce los KPIs golden y el ranking determinista", () => {
    expect(facts.totals).toEqual(golden.totals);
    expect(facts.ranking.worstRegion).toBe(golden.worstRegion);
    expect(facts.ranking.order).toEqual(["Sur", "Centro", "Occidente", "Norte", "Oriente"]);
    for (const expected of golden.regions) {
      const actual = facts.byRegion.find((row) => row.key === expected.key);
      expect(actual, `región ${expected.key}`).toMatchObject(expected);
    }
    expect(facts.decomposition).toEqual(golden.decomposition);
  });

  it("es idempotente y respeta filtros", () => {
    const second = computeFacts(normalizeSales(rawSales).clean, report, { brand: "Brío" });
    expect(second).toEqual(facts);
    const sur = computeFacts(clean, report, { brand: "Brío", region: "Sur" });
    expect(sur.totals.T1).toBe(363431600);
    expect(sur.totals.pct).toBe(-30.2745);
    expect(sur.byRegion).toHaveLength(1);
  });
});
