import { describe, expect, it } from "vitest";
import { parseCsv } from "../src/domain/csv";
import {
  addDataset,
  deleteDataset,
  listDatasets,
  loadSelectedData,
  validateUpload,
  MAX_DATASETS,
  MAX_TOTAL_DATASET_ROWS,
  type DatasetEnv,
} from "../src/domain/datasets";
import { computeFacts } from "../src/domain/analytics";
import { normalizeSales } from "../src/domain/quality";
import { makeCsv, StubD1 } from "./d1-stub";

function envWith(db: StubD1): DatasetEnv {
  return { DB: db as unknown as DatasetEnv["DB"] };
}

const H2 = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];

describe("datasets cargados", () => {
  it("parsea CSV con BOM y columnas contractuales", () => {
    const parsed = parseCsv(makeCsv(H2));
    expect(parsed.bomDetected).toBe(true);
    expect(parsed.columns).toHaveLength(9);
    expect(parsed.rows).toHaveLength(6);
    expect(parsed.rows[0]?.registro_id).toBe("N001");
    expect(parsed.rows[0]?.mes).toBe("2026-07");
  });

  it("rechaza columnas distintas", () => {
    expect(() => parseCsv("mes,marca\n2026-07,Brío\n")).toThrow(/Faltan columnas: registro_id, region/);
  });

  it("bloquea meses que ya pertenecen al dataset inicial", async () => {
    const env = envWith(new StubD1());
    const result = await validateUpload(env, makeCsv(["2026-05", "2026-06"]), "Solapado");
    expect(result.valid).toBe(false);
    expect(result.conflicts.map((item) => item.month)).toEqual(["2026-05", "2026-06"]);
    expect(result.conflicts.every((item) => item.datasetId === "default")).toBe(true);
  });

  it("detecta IDs repetidos aunque el CSV use caracteres invisibles", async () => {
    const env = envWith(new StubD1());
    const csv = makeCsv(H2).replace("N001", "V\u200b00001");
    const result = await validateUpload(env, csv, "Con ID camuflado");
    expect(result.idConflicts).toContain("V00001");
    expect(result.valid).toBe(false);
  });

  it("acepta meses impares y avisa que T1 y T2 no son homogéneos", async () => {
    const env = envWith(new StubD1());
    const result = await validateUpload(env, makeCsv(["2026-07", "2026-08", "2026-09"]));
    expect(result.valid).toBe(true);
    expect(result.quarterSplit).toBe("2026-07");
    expect(result.warnings.join(" ")).toMatch(/no será pareja/);
  });

  it("respeta el fin de T1 elegido y rechaza uno fuera del CSV", async () => {
    const env = envWith(new StubD1());
    const chosen = await validateUpload(env, makeCsv(H2), "H2", "2026-10");
    expect(chosen.valid).toBe(true);
    expect(chosen.quarterSplit).toBe("2026-10");
    const outside = await validateUpload(env, makeCsv(H2), "H2", "2026-12");
    expect(outside.valid).toBe(false);
    expect(outside.errors.join(" ")).toMatch(/primer período no puede terminar/);
  });

  it("un mes inválido no bloquea la carga: avisa y lo deja para cuarentena A2", async () => {
    const env = envWith(new StubD1());
    const result = await validateUpload(env, makeCsv([...H2.slice(0, 5), "2026-13"]), "Con error");
    expect(result.valid).toBe(true);
    expect(result.months).toEqual(H2.slice(0, 5));
    expect(result.warnings.join(" ")).toMatch(/1 fila con mes inválido \(2026-13\) se dejará fuera del análisis/);
  });

  it("rechaza nuevas cargas al llegar al tope de datasets o de filas", async () => {
    const db = new StubD1();
    for (let i = 0; i < MAX_DATASETS - 1; i += 1) {
      db.datasets.set(`extra-${i}`, {
        id: `extra-${i}`,
        name: `Extra ${i}`,
        sha256: `sha-${i}`,
        row_count: 1,
        columns_count: 9,
        bom_detected: 0,
        created_at: `2026-02-01T00:00:0${i % 10}.000Z`,
        min_month: "2027-01",
        max_month: "2027-01",
        quarter_split: "2027-01",
        rows_json: "[]",
      });
    }
    const preview = await validateUpload(envWith(db), makeCsv(H2), "Excedente");
    expect(preview.valid).toBe(false);
    expect(preview.errors.join(" ")).toMatch(/Límite de la demo alcanzado/);

    const big = new StubD1();
    big.datasets.set("grande", {
      id: "grande",
      name: "Grande",
      sha256: "sha-grande",
      row_count: MAX_TOTAL_DATASET_ROWS,
      columns_count: 9,
      bom_detected: 0,
      created_at: "2026-02-01T00:00:00.000Z",
      min_month: "2027-01",
      max_month: "2027-01",
      quarter_split: "2027-01",
      rows_json: "[]",
    });
    const byRows = await validateUpload(envWith(big), makeCsv(H2), "Excedente por filas");
    expect(byRows.valid).toBe(false);
    expect(byRows.errors.join(" ")).toMatch(/Límite de la demo alcanzado/);
  });

  it("guarda un dataset no solapado y calcula sobre la unión", async () => {
    const db = new StubD1();
    const env = envWith(db);
    const preview = await validateUpload(env, makeCsv(H2), "Brío 2026 H2");
    expect(preview.valid).toBe(true);
    expect(preview.quarterSplit).toBe("2026-09");
    expect(preview.brandCounts.Brío).toBe(6);

    const added = await addDataset(env, makeCsv(H2), "Brío 2026 H2");
    expect(added.status).toBe("created");
    expect(added.dataset?.minMonth).toBe("2026-07");
    const id = added.dataset!.id;

    const datasets = await listDatasets(env);
    expect(datasets).toHaveLength(2);

    const selected = await loadSelectedData(env, ["default", id]);
    expect(selected.months).toHaveLength(12);
    expect(selected.quarterSplit).toBe("2026-06");
    expect(selected.rows).toHaveLength(4006);

    const { clean, report } = normalizeSales(selected.rows, {
      bomDetected: selected.bomDetected,
      allowedMonths: new Set(selected.months),
      quarterSplit: selected.quarterSplit,
    });
    const facts = computeFacts(clean, report, { brand: "Brío" }, {
      datasetIds: ["default", id],
      months: selected.months,
      quarterSplit: selected.quarterSplit,
    });
    expect(facts.totals.T1).toBe(2715963700);
    expect(facts.totals.T2).toBe(6000000);
    expect(facts.months).toHaveLength(12);
    expect(facts.quarter_split).toBe("2026-06");
  });

  it("detecta duplicado por SHA y colisión de registro_id", async () => {
    const env = envWith(new StubD1());
    const csv = makeCsv(H2);
    expect((await addDataset(env, csv, "H2")).status).toBe("created");
    const duplicate = await addDataset(env, csv, "H2 otra vez");
    expect(duplicate.status).toBe("duplicate");
    expect(duplicate.preview.duplicateOf).toMatch(/^ds_/);

    const collision = await validateUpload(env, makeCsv(H2, { prefix: "V00" }), "Colisión");
    expect(collision.valid).toBe(false);
    expect(collision.idConflicts).toContain("V00001");
  });

  it("permite borrar el dataset incluido y partir desde cero", async () => {
    const env = envWith(new StubD1());
    expect(await deleteDataset(env, "default")).toBe(true);
    expect(await listDatasets(env)).toEqual([]);
    await expect(loadSelectedData(env, [])).rejects.toThrow(/sube un CSV/);

    const added = await addDataset(env, makeCsv(["2026-05", "2026-06"]), "Propio");
    expect(added.status).toBe("created");
    const selected = await loadSelectedData(env, []);
    expect(selected.datasets.map((d) => d.id)).toEqual([added.dataset!.id]);
  });
});
