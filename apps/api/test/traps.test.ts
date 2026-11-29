import { describe, expect, it } from "vitest";
import { computeFacts } from "../src/domain/analytics";
import { extractClaims, pct } from "../src/domain/claims";
import { buildFindings } from "../src/domain/findings";
import type { CleanSale, EvidenceChunk, QualityReport } from "../src/domain/types";
import { exactNamesIn } from "../src/domain/text";

const quality: QualityReport = { raw_rows: 4, clean_rows: 4, quarantined: [], issues: [], counts: {} };

function sale(n: number, mes: string, marca: string, canal: string, venta: number, quarter: "T1" | "T2"): CleanSale {
  return {
    registro_id: `R${n}`,
    mes,
    marca,
    region: "Norte",
    canal,
    punto_venta_id: "P-1",
    presentacion: "Individual",
    unidades: 10,
    venta,
    quarter,
    flags: [],
  };
}

describe("trampas resueltas en el dominio", () => {
  it("la tilde distingue dos marcas citadas en la pregunta", () => {
    expect(exactNamesIn("¿Cómo le fue a Peña y a «Pena»?", ["Alba", "Peña", "Pena"])).toEqual(["Peña", "Pena"]);
  });

  it("una cifra de canal se compara con la serie unificada, no con una grafía", () => {
    const rows = [sale(1, "2025-01", "Ola", "E-commerce", 100, "T1"), sale(2, "2025-02", "Ola", "E-commerce", 110, "T2")];
    const facts = computeFacts(rows, quality);
    const chunks: EvidenceChunk[] = [
      {
        id: "REP-01",
        doc: "Reporte",
        doc_id: "doc-1",
        source: "reporte",
        section: null,
        region: null,
        theme: "canal",
        text: "REP-01 | El canal e-commerce creció +10,15 %.",
        security_flag: false,
      },
    ];
    const claim = extractClaims(chunks, facts)[0]!;
    expect(claim.kind).toBe("variacion_reportada");
    expect(claim.claimed_pct).toBe(10.15);
    expect(claim.verdict).toBe("refutada");
  });

  it("una pregunta que pide COP y unidades reporta ambas variaciones", () => {
    const rows: CleanSale[] = [
      { ...sale(1, "2025-01", "Ola", "Moderno", 100, "T1"), unidades: 100 },
      { ...sale(2, "2025-02", "Ola", "Moderno", 112, "T2"), unidades: 92 },
    ];
    const facts = computeFacts(rows, quality, { presentacion: "Individual" });
    const set = buildFindings(
      "quantitative",
      "¿Qué pasó con el formato Individual: subió o bajó? Distigue COP de unidades.",
      facts,
      [],
      { metric: "unidades" },
    );
    expect(set.conclusion).toContain("8,00 %");
    expect(set.conclusion).toContain("12,00 %");
    expect(set.key_figures.length).toBeGreaterThanOrEqual(2);
  });

  it("una marca que también es región se compara con el total, no con la región", () => {
    const rows: CleanSale[] = [];
    let n = 0;
    for (const region of ["Costa", "Llanos"]) {
      const [u2, v2] = region === "Costa" ? [80, 900] : [110, 1010];
      rows.push({ ...sale(++n, "2025-12", "Costa", "Moderno", 1000, "T1"), region, unidades: 100 });
      rows.push({ ...sale(++n, "2026-01", "Costa", "Moderno", v2, "T2"), region, unidades: u2 });
    }
    const facts = computeFacts(rows, quality, { brand: "Costa" }, { months: ["2025-12", "2026-01"], quarterSplit: "2025-12" });
    const chunks: EvidenceChunk[] = [
      { id: "REP-01", doc: "Reporte", doc_id: "d", source: "reporte", section: null, region: null, theme: "ventas", text: "REP-01 | Las unidades de Costa cayeron -1,00 % entre T1 y T2.", security_flag: false },
      { id: "REP-02", doc: "Reporte", doc_id: "d", source: "reporte", section: null, region: null, theme: "ventas", text: "REP-02 | Las ventas netas de Costa cayeron -2,00 % en el período.", security_flag: false },
    ];
    const set = buildFindings("contrast", "El reporte afirma que las unidades cayeron -1,00 % y las ventas -2,00 %. ¿Qué hay de cierto?", facts, chunks);
    expect(set.conclusion).toContain(pct(facts.totals.unitsPct));
    expect(set.conclusion).toContain(pct(facts.totals.pct));
    expect(set.conclusion).not.toContain(pct(facts.byRegion[0]!.pct));
  });

  it("una comparación con filtro de región también contrasta la cifra total citada", () => {
    const rows: CleanSale[] = [
      { ...sale(1, "2025-01", "Alba", "Moderno", 1000, "T1"), region: "Centro" },
      { ...sale(2, "2025-02", "Alba", "Moderno", 850, "T2"), region: "Centro" },
      { ...sale(3, "2025-01", "Alba", "Moderno", 1000, "T1"), region: "Pacífico" },
      { ...sale(4, "2025-02", "Alba", "Moderno", 800, "T2"), region: "Pacífico" },
    ];
    const context = { months: ["2025-01", "2025-02"], quarterSplit: "2025-01" };
    const brand = computeFacts(rows, quality, { brand: "Alba" }, context);
    const centro = computeFacts(rows, quality, { brand: "Alba", region: "Centro" }, context);
    const chunks: EvidenceChunk[] = [
      { id: "REP-01", doc: "Reporte", doc_id: "d", source: "reporte", section: null, region: null, theme: "ventas", text: "REP-01 | Alba cayó -5,00 % en ventas netas totales.", security_flag: false },
      { id: "REP-02", doc: "Reporte", doc_id: "d", source: "reporte", section: null, region: null, theme: "ventas", text: "REP-02 | Centro es la región con mayor caída.", security_flag: false },
    ];
    const set = buildFindings(
      "contrast",
      "El reporte dice -5,00 % y que Centro es la peor región. ¿Es correcto?",
      centro,
      chunks,
      { wide: brand },
    );
    expect(set.conclusion).toContain(pct(brand.totals.pct));
    expect(set.conclusion).toContain("Pacífico");
    expect(set.claims.some((claim) => claim.calc_ids.includes("total") && claim.verdict === "refutada")).toBe(true);
  });

  it("una síntesis cualitativa nombra el empate entre regiones", () => {
    const rows: CleanSale[] = [
      sale(1, "2025-01", "Ola", "Moderno", 100, "T1"),
      sale(2, "2025-02", "Ola", "Moderno", 110, "T2"),
      { ...sale(3, "2025-01", "Ola", "Moderno", 100, "T1"), region: "Occidente" },
      { ...sale(4, "2025-02", "Ola", "Moderno", 110, "T2"), region: "Occidente" },
    ];
    const facts = computeFacts(rows, quality);
    const set = buildFindings("integrated", "Según consumidores, ¿qué temas hay en la región con menor crecimiento?", facts, []);
    expect(set.conclusion).toContain("empate entre Norte y Occidente");
  });

  it("dos marcas se explican por separado y no se unen", () => {
    const rows = [
      sale(1, "2025-01", "Peña", "Moderno", 100, "T1"),
      sale(2, "2025-02", "Peña", "Moderno", 80, "T2"),
      sale(3, "2025-01", "Pena", "Moderno", 100, "T1"),
      sale(4, "2025-02", "Pena", "Moderno", 120, "T2"),
    ];
    const facts = computeFacts(rows, quality);
    const brands = ["Peña", "Pena"].map((brand) =>
      computeFacts(rows.filter((row) => row.marca === brand), quality, { brand }),
    );
    const set = buildFindings("quantitative", "¿Cómo le fue a Peña y a Pena?", facts, [], {
      brands,
      scope: "Peña y Pena",
    });
    expect(set.conclusion).toContain("Peña bajó 20,0 %");
    expect(set.conclusion).toContain("Pena subió 20,0 %");
    expect(set.conclusion).toContain("No se unen");
    expect(set.key_figures).toHaveLength(2);
  });
});
