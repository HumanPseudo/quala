import { describe, expect, it } from "vitest";
import { comparePeriods, comparisonOptions, defaultComparison, describePeriod, inPeriod, ofPeriod } from "../src/domain/periods";

const range = (from: string, n: number) =>
  Array.from({ length: n }, (_, i) => {
    const total = Number(from.slice(0, 4)) * 12 + Number(from.slice(5, 7)) - 1 + i;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
  });

describe("nombres de los períodos (sin «T1/T2»)", () => {
  it("reconoce trimestres, semestres, años y meses del calendario", () => {
    expect(describePeriod(range("2026-01", 3)).name).toBe("1.er trimestre de 2026");
    expect(describePeriod(range("2025-10", 3)).name).toBe("4.º trimestre de 2025");
    expect(describePeriod(range("2025-07", 6)).name).toBe("2.º semestre de 2025");
    expect(describePeriod(range("2026-01", 12)).name).toBe("año 2026");
    expect(describePeriod(["2026-03"]).name).toBe("marzo de 2026");
  });

  it("si no es un período del calendario, nombra los meses", () => {
    expect(describePeriod(range("2026-02", 3)).name).toBe("feb–abr 2026");
    expect(describePeriod(range("2025-11", 3)).name).toBe("nov 2025–ene 2026");
    expect(describePeriod(["2026-01", "2026-02", "2026-04"]).name).toBe("ene–abr 2026 (faltan meses)");
  });

  it("dice qué meses cubre (para el tooltip)", () => {
    expect(describePeriod(range("2026-01", 3)).months).toBe("enero, febrero y marzo de 2026");
  });

  it("arma frases naturales con «del», «al» y «en el»", () => {
    const q1 = describePeriod(range("2026-01", 3));
    const q2 = describePeriod(range("2026-04", 3));
    expect(comparePeriods(q1, q2)).toBe("del 1.er al 2.º trimestre de 2026");
    expect(comparePeriods(describePeriod(["2026-03"]), describePeriod(["2026-04"]))).toBe("de marzo a abril de 2026");
    expect(comparePeriods(describePeriod(range("2025-10", 3)), q1)).toBe("del 4.º trimestre de 2025 al 1.er trimestre de 2026");
    expect(comparePeriods(describePeriod(range("2026-02", 3)), describePeriod(range("2026-05", 3)))).toBe("de feb–abr a may–jul 2026");
    expect(ofPeriod(q1)).toBe("del 1.er trimestre de 2026");
    expect(inPeriod(q2)).toBe("en el 2.º trimestre de 2026");
  });
});

describe("opciones de comparación (siempre del mismo largo)", () => {
  it("con enero a junio ofrece trimestres y meses, nunca un trimestre frente a un mes", () => {
    const options = comparisonOptions(range("2026-01", 6));
    expect(options.map((o) => o.label)).toEqual([
      "1.er trimestre frente a 2.º trimestre de 2026",
      "Enero frente a febrero de 2026",
      "Febrero frente a marzo de 2026",
      "Marzo frente a abril de 2026",
      "Abril frente a mayo de 2026",
      "Mayo frente a junio de 2026",
    ]);
    for (const o of options) expect(o.a.months.split(/,| y /).length).toBe(o.b.months.split(/,| y /).length);
    expect(defaultComparison(options, range("2026-01", 6), "2026-03")?.label).toBe("1.er trimestre frente a 2.º trimestre de 2026");
  });

  it("con un año completo ofrece semestres y trimestres seguidos", () => {
    const labels = comparisonOptions(range("2025-01", 12)).map((o) => `${o.group}: ${o.label}`);
    expect(labels).toContain("Semestre contra semestre: 1.er semestre frente a 2.º semestre de 2025");
    expect(labels).toContain("Trimestre contra trimestre: 3.er trimestre frente a 4.º trimestre de 2025");
    expect(labels.filter((l) => l.startsWith("Trimestre"))).toHaveLength(3);
  });

  it("cruza el año: 4.º trimestre de 2025 frente a 1.er trimestre de 2026", () => {
    expect(comparisonOptions(range("2025-10", 6))[0]?.label).toBe("4.º trimestre de 2025 frente a 1.er trimestre de 2026");
  });

  it("datos que no empiezan en un trimestre: bloques de tres meses seguidos", () => {
    const options = comparisonOptions(range("2026-02", 6));
    expect(options[0]).toMatchObject({ group: "Tres meses contra tres meses", label: "Feb–abr 2026 frente a may–jul 2026" });
  });

  it("no une meses separados por un hueco", () => {
    expect(comparisonOptions(["2026-01", "2026-03"])).toEqual([]);
  });
});
