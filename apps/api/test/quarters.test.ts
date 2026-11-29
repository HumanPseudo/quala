import { describe, expect, it } from "vitest";
import { computeFacts } from "../src/domain/analytics";
import { calendarQuarters, planPeriods } from "../src/domain/quarters";
import type { CleanSale, QualityReport } from "../src/domain/types";

const range = (year: number, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${year}-${String(from + i).padStart(2, "0")}`);

// Brío (enunciado): ene–jun 2026, corte por defecto en marzo → T1 frente a T2.
const BRIO = range(2026, 1, 6);
// Huella: año 2025 completo, corte por defecto en junio → semestre contra semestre.
const HUELLA = range(2025, 1, 12);
// Brisa: año fiscal oct 2025 – mar 2026.
const BRISA = [...range(2025, 10, 12), ...range(2026, 1, 3)];

describe("calendarQuarters", () => {
  it("lista todos los trimestres de calendario presentes, también entre años", () => {
    expect(calendarQuarters(HUELLA).map((q) => `${q.year}-T${q.n}`)).toEqual(["2025-T1", "2025-T2", "2025-T3", "2025-T4"]);
    expect(calendarQuarters(BRISA).map((q) => `${q.year}-T${q.n}`)).toEqual(["2025-T4", "2026-T1"]);
    expect(calendarQuarters([...BRIO, "2026-13"])).toHaveLength(2);
  });
});

describe("planPeriods", () => {
  it("sin mención de período usa el corte del dataset (enunciado: T1 frente a T2)", () => {
    const plan = planPeriods("¿Qué hallazgos explican el deterioro de Brío?", BRIO, "2026-03");
    expect(plan.main).toBeUndefined();
    expect(plan.missing).toEqual([]);
  });

  it("la consulta del enunciado («entre T1 y T2 de 2026») da la misma ventana por defecto", () => {
    const plan = planPeriods("¿Cuál fue la región con mayor caída entre T1 y T2 de 2026?", BRIO, "2026-03");
    expect(plan.main).toEqual({ months: BRIO, split: "2026-03" });
  });

  it("compara T3 frente a T4 cuando la pregunta los nombra", () => {
    const plan = planPeriods("¿Qué región cayó más entre T3 y T4?", HUELLA, "2025-06");
    expect(plan.main).toEqual({ months: range(2025, 7, 12), split: "2025-09" });
  });

  it("entiende ordinales en palabras y con año", () => {
    const plan = planPeriods("Compara el segundo trimestre de 2025 con el tercer trimestre de 2025", HUELLA, "2025-06");
    expect(plan.main).toEqual({ months: range(2025, 4, 9), split: "2025-06" });
  });

  it("un trimestre solo se compara con el anterior", () => {
    const plan = planPeriods("¿Cómo le fue a Huella en el Q4?", HUELLA, "2025-06");
    expect(plan.main).toEqual({ months: range(2025, 7, 12), split: "2025-09" });
  });

  it("compara trimestres de años distintos (T4 2025 frente a T1 2026)", () => {
    const plan = planPeriods("¿Cuánto cambió entre el T4 de 2025 y el T1 de 2026?", BRISA, "2025-12");
    expect(plan.main).toEqual({ months: BRISA, split: "2025-12" });
  });

  it("semestre y Q4 en la misma pregunta: semestre como corte principal y Q4 aparte", () => {
    const plan = planPeriods("¿Cuál fue la peor región del semestre y cuál fue la peor del Q4?", HUELLA, "2025-06");
    expect(plan.main).toBeUndefined();
    expect(plan.extra).toEqual({ months: range(2025, 7, 12), split: "2025-09" });
  });

  it("«Da T1, T2» en una pregunta de semestres nombra los lados, no el calendario", () => {
    const plan = planPeriods("¿Creció o cayó Huella en el segundo semestre de 2025? Da T1, T2 y Δ%.", HUELLA, "2025-06");
    expect(plan.main).toBeUndefined();
    expect(plan.missing).toEqual([]);
  });

  it("«entre T1 y T2» en datos sin T2 de calendario se lee como los dos lados del corte", () => {
    const plan = planPeriods("¿Cuánto cambiaron las unidades de Costa entre T1 y T2?", BRISA, "2025-12");
    expect(plan.main).toBeUndefined();
    expect(plan.missing).toEqual([]);
  });

  it("un trimestre que no está en los datos se informa como faltante", () => {
    const plan = planPeriods("¿Qué pasó con Brío en el T3 de 2026?", BRIO, "2026-03");
    expect(plan.missing).toEqual(["3.er trimestre de 2026"]);
    expect(plan.available).toEqual(["1.er trimestre de 2026", "2.º trimestre de 2026"]);
  });

  it("«último trimestre» toma el último trimestre cargado", () => {
    const plan = planPeriods("¿Cuál fue la peor región en el último trimestre?", HUELLA, "2025-06");
    expect(plan.main).toEqual({ months: range(2025, 7, 12), split: "2025-09" });
  });
});

describe("serie trimestral en los hechos", () => {
  const quality: QualityReport = { raw_rows: 0, clean_rows: 0, quarantined: [], issues: [], counts: {} };
  const row = (mes: string, venta: number): CleanSale => ({
    registro_id: mes, mes, marca: "Huella", region: "Norte", canal: "Moderno", punto_venta_id: "P1",
    presentacion: "Familiar", unidades: 10, venta, quarter: mes <= "2025-09" ? "T1" : "T2", flags: [],
  });

  it("incluye todos los trimestres aunque la comparación sea solo T3 frente a T4", () => {
    const all = HUELLA.map((mes, i) => row(mes, 100 + i * 10));
    const window = all.filter((r) => r.mes >= "2025-07");
    const facts = computeFacts(window, quality, { brand: "Huella" }, {
      months: range(2025, 7, 12), quarterSplit: "2025-09", seriesRows: all,
    });
    expect(facts.byQuarter.map((q) => q.key)).toEqual(["2025-T1", "2025-T2", "2025-T3", "2025-T4"]);
    expect(facts.byQuarter[0]!.pct).toBeNull();
    // T1 = 100+110+120 = 330; T2 = 130+140+150 = 420 → +27,27 %.
    expect(facts.byQuarter[1]!.venta).toBe(420);
    expect(facts.byQuarter[1]!.pct).toBeCloseTo(27.2727, 3);
    expect(facts.calc_ids).toContain("quarterly");
    // La comparación A/B sigue siendo T3 frente a T4.
    expect(facts.totals.T1).toBe(160 + 170 + 180);
    expect(facts.totals.T2).toBe(190 + 200 + 210);
  });
});
