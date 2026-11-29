import { describe, expect, it } from "vitest";
import { BRAND_CATALOG, BRAND_NAMES, canonicalBrand } from "../src/domain/catalog";
import { computeFacts } from "../src/domain/analytics";
import { normalizeSales } from "../src/domain/quality";
import manifestJson from "../src/data/manifest.json";
import salesJson from "../src/data/sales.json";
import type { DataManifest, RawSale } from "../src/domain/types";

const manifest = manifestJson as DataManifest;
const rawSales = salesJson as RawSale[];
const { clean, report } = normalizeSales(rawSales, { bomDetected: manifest.bom_detected });

describe("catálogo de marcas derivado de la data", () => {
  it("contiene todas las marcas del CSV, no una lista fija", () => {
    expect(BRAND_NAMES).toEqual(["Senda", "Luma", "Nativa", "Brío", "Rizo"]);
    expect(BRAND_CATALOG.reduce((sum, entry) => sum + entry.rows, 0)).toBe(rawSales.length);
  });

  it("pliega variantes de marca a la forma canónica", () => {
    expect(canonicalBrand("BRIO")).toBe("Brío");
    expect(canonicalBrand(" brio ")).toBe("Brío");
    expect(canonicalBrand("nativa")).toBe("Nativa");
    expect(canonicalBrand("MarcaNueva")).toBe("MarcaNueva");
  });

  it("analiza cualquier marca del catálogo con el mismo contrato", () => {
    for (const brand of BRAND_NAMES) {
      const facts = computeFacts(clean, report, { brand });
      expect(facts.universe.brand).toBe(brand);
      expect(facts.totals.T1).toBeGreaterThan(0);
      expect(facts.totals.T2).toBeGreaterThan(0);
      expect(facts.calc_ids).toContain("total");
    }
  });

  it("sin filtro de marca analiza el universo completo", () => {
    const all = computeFacts(clean, report);
    const brio = computeFacts(clean, report, { brand: "Brío" });
    expect(all.universe.brand).toBeNull();
    expect(all.totals.T1).toBeGreaterThan(brio.totals.T1);
  });
});
