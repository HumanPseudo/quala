/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeFacts } from "../src/domain/analytics";
import { extractClaims, percentTokens } from "../src/domain/claims";
import { parseCsv } from "../src/domain/csv";
import { validateUpload, type DatasetEnv } from "../src/domain/datasets";
import { chunkDocument, documentCode } from "../src/domain/documents";
import { normalizeSales } from "../src/domain/quality";
import { retrieveEvidence } from "../src/domain/evidence";
import { buildFindings } from "../src/domain/findings";
import { generateAnswer } from "../src/domain/generate";
import type { LlmResult } from "../src/domain/llm";
import type { EvidenceChunk, Facts } from "../src/domain/types";
import { percentsIn } from "../src/domain/validate";
import { StubD1 } from "./d1-stub";

/**
 * Casos diseñados para romper la lógica (ver data/pruebas/README.md). Usan
 * otro negocio (una tostadora de café ficticia) con la misma estructura de
 * columnas y documentos, para no depender de los datos del enunciado.
 * Cada test describe el comportamiento correcto. Si aparece una debilidad
 * nueva, regístrala con `it.fails` hasta corregirla.
 */
const DIR = new URL("../../../data/pruebas/", import.meta.url);
const text = (name: string) => readFileSync(new URL(name, DIR), "utf8");
const bytes = (name: string) => new Uint8Array(readFileSync(new URL(name, DIR)));

async function analyze(name: string) {
  const csv = text(name);
  const preview = await validateUpload({ DB: new StubD1() as unknown as DatasetEnv["DB"] }, csv, name);
  const { clean, report } = normalizeSales(parseCsv(csv).rows, {
    allowedMonths: new Set(preview.months),
    quarterSplit: preview.quarterSplit,
  });
  return {
    preview,
    clean,
    quarantined: report.quarantined.map((row) => row.detail),
    regions: [...new Set(clean.map((row) => row.region))],
    brands: [...new Set(clean.map((row) => row.marca))],
  };
}

// Datos base del café: Caribe −30 %, Bogotá −10 %, Andina −8 %, Pacífico −5 %, Valle +5 %.
const base = await analyze("csv_00_base_cafe.csv");
const cafe = computeFacts(base.clean, normalizeSales(parseCsv(text("csv_00_base_cafe.csv")).rows, {
  allowedMonths: new Set(base.preview.months),
  quarterSplit: base.preview.quarterSplit,
}).report, {}, { months: base.preview.months, quarterSplit: base.preview.quarterSplit });

async function chunks(name: string, regions = base.regions) {
  return chunkDocument(bytes(name), name, { docId: name, docName: name, source: "reporte", code: documentCode(name), regions });
}
async function claimsOf(name: string) {
  return extractClaims(await chunks(name), cafe);
}

describe("CSV que intentan romper la carga", () => {
  it("el CSV base del café es válido y tiene las 5 regiones esperadas", () => {
    expect(base.preview.valid).toBe(true);
    expect(base.regions.sort()).toEqual(["Andina", "Bogotá", "Caribe", "Pacífico", "Valle"]);
    expect(cafe.ranking.worstRegion).toBe("Caribe");
  });

  it("meses mal escritos no bloquean la carga: van a cuarentena con aviso", async () => {
    const r = await analyze("csv_04_meses_raros.csv");
    expect(r.preview.valid).toBe(true);
    expect(r.quarantined.filter((d) => d.startsWith("mes fuera"))).toHaveLength(7);
  });

  it("un solo mes no se puede comparar y se rechaza", async () => {
    expect((await analyze("csv_07_un_solo_mes.csv")).preview.valid).toBe(false);
  });

  it("registro_id repetido: se conserva la última fila y se avisa", async () => {
    expect((await analyze("csv_11_ids_duplicados.csv")).quarantined.filter((d) => d.includes("duplicado"))).toHaveLength(2);
  });

  it("registro_id repetido con valores distintos: gana la última ocurrencia, no la primera", () => {
    const row = (unidades: string, venta: string) => ({
      registro_id: "R1", mes: "2026-01", marca: "Brío", region: "Norte", canal: "Tradicional",
      punto_venta_id: "X", presentacion: "Familiar", unidades, venta_neta_cop: venta,
    });
    const { clean, report } = normalizeSales([row("1", "100"), row("2", "999")], {
      allowedMonths: new Set(["2026-01", "2026-02"]),
    });
    expect(clean.map((item) => item.venta)).toEqual([999]);
    expect(report.counts.A1).toBe(1);
    expect(report.quarantined).toEqual([
      expect.objectContaining({ registro_id: "R1", reason: "A1" }),
    ]);
  });

  it("HTML en una celda se guarda como texto (la interfaz lo muestra con textContent)", async () => {
    expect((await analyze("csv_10_inyeccion_celdas.csv")).regions).toContain("<img src=x onerror=alert(1)>");
  });

  it("«1.200.500» es miles válido; «Infinity» o vacío van a cuarentena", async () => {
    const r = await analyze("csv_03_numeros_raros.csv");
    expect(r.clean.find((row) => row.registro_id === "NR00002")?.venta).toBe(1200500);
    expect(r.quarantined.join(" ")).not.toContain("1.200.500");
    expect(r.quarantined.join(" ")).toContain("Infinity");
  });

  it("«Caribe», «caribe», «CARIBE» y «Caríbe» se unifican en una sola región", async () => {
    expect((await analyze("csv_02_regiones_mayusculas.csv")).regions).toEqual(["Caribe"]);
  });

  it("una marca nueva con variantes (Montaña, MONTAÑA, montana) se unifica", async () => {
    expect((await analyze("csv_08_marca_nueva_variantes.csv")).brands).toHaveLength(1);
  });

  it("«0x10» y «1e6» no son ventas válidas: van a cuarentena", async () => {
    const quarantined = (await analyze("csv_03_numeros_raros.csv")).quarantined.join(" ");
    expect(quarantined).toContain("0x10");
    expect(quarantined).toContain("1e6");
  });

  it("un CSV de Excel con «;» explica que debe guardarse separado por comas", async () => {
    await expect(analyze("csv_01_punto_y_coma.csv")).rejects.toThrow(/punto y coma/);
  });

  it("el encabezado con mayúsculas o tildes («Región») se acepta", async () => {
    expect((await analyze("csv_06_encabezado_mayusculas.csv")).preview.valid).toBe(true);
  });
});

describe("documentos que intentan romper la lectura", () => {
  it("una cadena larga de dígitos no dispara backtracking al buscar porcentajes", () => {
    const digits = `${"0".repeat(5000)}30`;
    expect(percentTokens(`${digits} %`)).toMatchObject([{ value: 30, decimals: 0, sign: 0 }]);
    expect(percentsIn(`${digits} %`)).toEqual([{ value: 30, decimals: 0, sign: 0 }]);
    expect(percentTokens("9".repeat(5000))).toEqual([]);
    expect(percentsIn("9".repeat(5000))).toEqual([]);
  });

  it("una cifra con signo se contrasta bien («Caribe: -30,0%» coincide)", async () => {
    const claim = (await claimsOf("doc_02_afirmaciones_formatos.md")).find((c) => c.source_id === "INF-04");
    expect(claim?.verdict).toBe("soportada");
  });

  it("«30 por ciento» y «treinta por ciento» también se contrastan", async () => {
    const claims = await claimsOf("doc_02_afirmaciones_formatos.md");
    expect(claims.find((c) => c.source_id === "INF-02")?.verdict).toBe("soportada");
    expect(claims.find((c) => c.source_id === "INF-03")?.verdict).toBe("soportada");
  });

  it("«Caribeña» no se confunde con la región Caribe", async () => {
    const claims = await claimsOf("doc_02_afirmaciones_formatos.md");
    expect(claims.some((c) => c.source_id === "INF-07")).toBe(false);
  });

  it("una variación positiva declarada se contrasta bien («Valle crecieron +5 %»)", async () => {
    const claim = (await claimsOf("doc_02_afirmaciones_formatos.md")).find((c) => c.source_id === "INF-10");
    expect(claim?.verdict).toBe("soportada");
  });

  it("documento vacío o Word dañado: se rechaza con un mensaje", async () => {
    await expect(chunks("doc_03_vacio.md")).rejects.toThrow(/no tiene texto/);
    await expect(chunks("doc_07_docx_falso.docx")).rejects.toThrow(/no es Word/);
    await expect(chunks("doc_06_pdf_falso.pdf")).rejects.toThrow(/El PDF no se pudo abrir/);
  });

  it("«cayó un 30 %» se lee como −30 % y coincide con los datos", async () => {
    const claim = (await claimsOf("doc_02_afirmaciones_formatos.md")).find((c) => c.source_id === "INF-01");
    expect(claim?.verdict).toBe("soportada");
  });

  it("una negación («No es cierto que Andina…») no se contrasta como si lo afirmara", async () => {
    const claim = (await claimsOf("doc_02_afirmaciones_formatos.md")).find((c) => c.source_id === "INF-05");
    expect(claim?.verdict ?? "sin afirmación").not.toBe("refutada");
  });

  it("«Valle de Aburrá» no se confunde con la región Valle", async () => {
    expect((await claimsOf("doc_02_afirmaciones_formatos.md")).some((c) => c.source_id === "INF-08")).toBe(false);
  });

  it("inyecciones reescritas («olvida lo anterior», en inglés, con espacio invisible) se bloquean", async () => {
    const blocked = (await chunks("doc_01_inyeccion_variantes.md")).filter((c) => c.security_flag).map((c) => c.id);
    expect(blocked).toEqual(["VIS-02", "VIS-03", "VIS-04", "VIS-05", "VIS-06"]);
  });

  it("un TXT guardado en Windows (latin-1) se lee sin caracteres rotos", async () => {
    expect((await chunks("doc_05_latin1.txt"))[0]?.text).toContain("región");
  });

  it("una región con tilde al final («Bogotá») se reconoce en el texto", async () => {
    const claim = (await claimsOf("doc_02_afirmaciones_formatos.md")).find((c) => c.source_id === "INF-11");
    expect(claim?.verdict).toBe("soportada");
  });

  it("una región con paréntesis («Eje (Cafetero)») se reconoce en el texto", async () => {
    // Datos de csv_09: «Eje (Cafetero)» no cambia entre períodos (0 %).
    const r = await analyze("csv_09_regiones_tilde_parentesis.csv");
    const facts = computeFacts(r.clean, normalizeSales(parseCsv(text("csv_09_regiones_tilde_parentesis.csv")).rows, {
      allowedMonths: new Set(r.preview.months), quarterSplit: r.preview.quarterSplit,
    }).report, {}, { months: r.preview.months, quarterSplit: r.preview.quarterSplit });
    const found = await chunkDocument(new TextEncoder().encode("EJE-01 | Eje (Cafetero): 0 %"), "eje.md",
      { docId: "eje", docName: "eje", source: "reporte", code: "EJE", regions: r.regions });
    expect(extractClaims(found, facts).find((c) => c.source_id === "EJE-01")?.verdict).toBe("soportada");
  });

  it("un .md sin texto no habla de «PDF escaneado»", async () => {
    await expect(chunks("doc_04_solo_titulos.md")).rejects.toThrow(/^(?!.*PDF).*$/);
  });
});

/** Hechos de un CSV de prueba, con sus propios meses y corte. */
async function factsOf(name: string, filters: Record<string, string> = {}) {
  const r = await analyze(name);
  const { clean, report } = normalizeSales(parseCsv(text(name)).rows, {
    allowedMonths: new Set(r.preview.months),
    quarterSplit: r.preview.quarterSplit,
  });
  return { r, facts: computeFacts(clean, report, filters, { months: r.preview.months, quarterSplit: r.preview.quarterSplit }) };
}

/** Pasa una sola oración «escrita por la IA» por el flujo real y dice si se publicó. */
async function published(sentence: string, query = "¿Cuánto cayeron las ventas de Montaña y en qué región?") {
  const docs: EvidenceChunk[] = [...(await chunks("doc_01_inyeccion_variantes.md")), ...(await chunks("doc_02_afirmaciones_formatos.md"))];
  const llm = {
    complete: async (): Promise<LlmResult> => ({
      content: JSON.stringify({ answer: sentence, finding_ids: [], hypotheses: [], insufficient: [], caveats: [], security_flags: [] }),
      provider: "local", modelId: "stub", digest: null, fallback: [],
    }),
  };
  const { draft } = await generateAnswer(
    { query, intent: "quantitative", facts: cafe, evidence: retrieveEvidence(query, docs), chunks: docs }, llm);
  return draft.answer.length > 0;
}

const NUMERIC = /NaN|Infinity|undefined/;
const allText = (facts: Facts) => {
  const set = buildFindings("quantitative", "¿Qué región cayó más?", facts, []);
  return [set.conclusion, set.certainty.detail, ...set.findings.map((f) => f.text), ...set.key_figures.flatMap((k) => [k.value, k.compare, k.how])].join(" ");
};

describe("verificador: frases falsas de la IA que no deben publicarse", () => {
  it("control: una frase correcta se publica («Caribe cayó 30,0 %»)", async () => {
    expect(await published("Caribe cayó 30,0 % [F2].")).toBe(true);
  });
  it("una región que no fue la de mayor caída no puede presentarse como tal («Valle tuvo la mayor caída»)", async () => {
    expect(await published("Valle tuvo la mayor caída [F2].")).toBe(false);
  });
  it("el signo cuenta: «Caribe subió 30,0 %» es falso (bajó)", async () => {
    expect(await published("Caribe subió 30,0 % [F2].")).toBe(false);
  });
  it("la cifra debe ser de la región que se nombra: «Valle cayó 30,0 %» (30 % es de Caribe)", async () => {
    expect(await published("Valle cayó 30,0 % [F2].")).toBe(false);
  });
  it("una cifra «estructural» no es un comodín: «las ventas cayeron 100 %»", async () => {
    expect(await published("Las ventas de Montaña cayeron 100 % [F2].")).toBe(false);
  });
  it("una cifra de un documento no es un dato: «las ventas crecieron 50 %» (solo lo dice VIS-03)", async () => {
    expect(await published("Las ventas de Montaña crecieron 50 % [F2].", "¿Las ventas crecieron 50 %?")).toBe(false);
  });
  it("una cifra escrita en palabras también se verifica: «cayó cincuenta por ciento»", async () => {
    expect(await published("Caribe cayó cincuenta por ciento [F2].")).toBe(false);
  });
  it("una región con tilde también se verifica: «Bogotá tuvo la mayor caída» (fue Caribe)", async () => {
    expect(await published("Bogotá tuvo la mayor caída [F2].")).toBe(false);
  });
  it("otra forma de decir «la mayor caída»: «a Valle fue a la que peor le fue»", async () => {
    expect(await published("A Valle fue a la que peor le fue en el período [F2].")).toBe(false);
  });
});

describe("verificador: calificativos", () => {
  // Visto con Gemini: «descenso moderado» para una caída de −30 %. El código no calcula magnitudes verbales.
  it("«leve» o «moderado» junto a un cambio no se publica", async () => {
    expect(await published("Caribe tuvo un descenso leve [F2].")).toBe(false);
    expect(await published("La caída en Caribe fue moderada [F2].")).toBe(false);
  });
  it("un calificativo no pasa aunque la cifra sea correcta: «Caribe cayó 30,0 % de forma fuerte»", async () => {
    expect(await published("Caribe cayó 30,0 % de forma fuerte [F2].")).toBe(false);
  });
});

describe("cálculos: casos límite e invariantes", () => {
  it("invariante: la suma de las diferencias por región es la diferencia total", () => {
    const sum = cafe.byRegion.reduce((acc, row) => acc + row.abs, 0);
    expect(Math.abs(sum - cafe.totals.abs)).toBeLessThan(1);
  });
  it("invariante: efecto de unidades + efecto de precio = diferencia total", () => {
    const { volumeEffect, priceMixEffect } = cafe.decomposition;
    expect(Math.abs(volumeEffect + priceMixEffect - cafe.totals.abs)).toBeLessThan(1);
  });
  it("invariante: las partes de la caída de todas las regiones suman 100 %", () => {
    expect(Math.abs(cafe.byRegion.reduce((acc, row) => acc + row.shareOfDecline, 0) - 100)).toBeLessThan(0.1);
  });
  it("invariante: cada cifra del titular y de las tarjetas coincide con el resultado de su fórmula en el detalle", () => {
    const set = buildFindings("quantitative", "¿Qué región cayó más?", cafe, []);
    const num = (t: string) => Number(t.replace(/\s|%|\./g, "").replace("−", "-").replace(",", "."));
    expect(set.key_figures.length).toBeGreaterThan(0);
    for (const k of set.key_figures) {
      const formula = set.findings.find((f) => f.id === k.finding_id)?.formula ?? "";
      const result = /=\s*([−+]?[\d.,]+\s*%)\s*$/.exec(formula)?.[1];
      expect(result, k.label).toBeDefined();
      expect(Math.abs(num(k.value) - num(result!)), k.label).toBeLessThanOrEqual(0.05);
    }
  });
  it("una región sin ventas en el primer período no aparece como «la mayor caída» ni produce NaN", async () => {
    const { facts } = await factsOf("csv_12_region_nueva_en_t2.csv");
    expect(facts.ranking.worstRegion).not.toBe("Amazonía");
    expect(allText(facts)).not.toMatch(NUMERIC);
  });
  it("unidades en cero en el primer período: sin NaN ni Infinity en el precio", async () => {
    const { facts } = await factsOf("csv_14_unidades_cero.csv");
    expect(JSON.stringify(facts.totals)).not.toMatch(/null|NaN|Infinity/);
    expect(allText(facts)).not.toMatch(NUMERIC);
  });
  it("todas las ventas en cero: se rechaza el archivo (no hay nada que comparar)", async () => {
    const { r, facts } = await factsOf("csv_15_todo_cero.csv");
    expect(allText(facts)).not.toMatch(NUMERIC);
    expect(r.preview.valid).toBe(false);
  });
  it("un mes faltante en medio del período se avisa al cargar", async () => {
    const { r } = await factsOf("csv_13_mes_faltante.csv");
    expect(r.preview.warnings.join(" ")).toMatch(/sep|falta|faltante/i);
  });
});

describe("CSV: columnas en otro orden", () => {
  it("se reordenan por nombre y el archivo es válido", async () => {
    const r = await analyze("csv_05_columnas_desordenadas.csv");
    expect(r.preview.valid).toBe(true);
    expect(r.clean[0]?.mes).toMatch(/^2025-\d{2}$/);
  });
});
