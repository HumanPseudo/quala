import { describe, expect, it } from "vitest";
import { inferSales } from "../src/domain/inference";
import type { CleanSale } from "../src/domain/types";

function sale(region: string, quarter: "T1" | "T2", venta: number | null): CleanSale {
  return {
    registro_id: `${region}-${quarter}-${venta}`,
    mes: quarter === "T1" ? "2026-01" : "2026-04",
    marca: "Brío",
    region,
    canal: "Moderno",
    punto_venta_id: "P-001",
    presentacion: "Familiar",
    unidades: 1,
    venta,
    quarter,
    flags: [],
  };
}

describe("inferencia bootstrap determinista", () => {
  const rows = [
    sale("Sur", "T1", 100),
    sale("Sur", "T1", 200),
    sale("Sur", "T1", 300),
    sale("Sur", "T2", 400),
    sale("Sur", "T2", 500),
    sale("Sur", "T2", 600),
    sale("Centro", "T1", null),
  ];

  it("usa 1000 remuestreos con semilla fija y produce el mismo resultado", () => {
    const first = inferSales(rows);
    const second = inferSales(rows);
    expect(first.resamples).toBe(1000);
    expect(first.seed).toBe(20260630);
    expect(first).toEqual(second);
  });

  it("calcula promedios e IC95 por región y trimestre y excluye ventas nulas", () => {
    const result = inferSales(rows);
    expect(result.method).toBe("bootstrap_percentile");
    expect(result.byRegion).toHaveLength(2);
    const surT1 = result.byRegion.find(
      (row) => row.region === "Sur" && row.quarter === "T1",
    );
    expect(surT1).toMatchObject({ n: 3, mean: 200 });
    expect(surT1?.ci95[0]).toBeLessThanOrEqual(surT1?.ci95[1] ?? 0);
    expect(result.byRegion.some((row) => row.region === "Centro")).toBe(false);
    expect(result.caveat).toMatch(/no estiman población/i);
  });
});
