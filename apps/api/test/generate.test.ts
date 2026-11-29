import { describe, expect, it } from "vitest";
import { computeFacts } from "../src/domain/analytics";
import { retrieveEvidence } from "../src/domain/evidence";
import { buildFindings, type Intent } from "../src/domain/findings";
import { buildUserPrompt, generateAnswer, promptEvidence } from "../src/domain/generate";
import type { LlmResult } from "../src/domain/llm";
import { normalizeSales } from "../src/domain/quality";
import chunksJson from "../src/data/evidence.json";
import manifestJson from "../src/data/manifest.json";
import salesJson from "../src/data/sales.json";
import type { DataManifest, EvidenceChunk, Facts, RawSale } from "../src/domain/types";

const manifest = manifestJson as DataManifest;
const { clean, report } = normalizeSales(salesJson as RawSale[], {
  bomDetected: manifest.bom_detected,
});
const facts = computeFacts(clean, report, { brand: "Brío" });
const chunks = chunksJson as EvidenceChunk[];

function stub(payload: unknown) {
  return {
    complete: async (): Promise<LlmResult> => ({
      content: JSON.stringify(payload),
      provider: "local",
      modelId: "stub",
      digest: null,
      fallback: [],
    }),
  };
}

function run(query: string, intent: Intent, payload: unknown, input: Facts = facts) {
  return generateAnswer(
    { query, intent, facts: input, evidence: retrieveEvidence(query, chunks), chunks },
    stub(payload),
  );
}

describe("hallazgos deterministas", () => {
  it("muestra valores y cálculo de la región con mayor caída", () => {
    const set = buildFindings("quantitative", "¿Qué región cayó más?", facts, chunks);
    expect(set.conclusion).toBe(
      "Las ventas netas de Brío bajaron 10,5 % (−$150,5 M) del 1.er al 2.º trimestre de 2026. Por región, la que más cayó es Sur.",
    );
    const worst = set.findings.find((finding) => finding.calc_ids.includes("region_abs"))!;
    expect(worst.text).toContain("$363.431.600");
    expect(worst.text).toContain("$253.404.600");
    expect(worst.text).not.toContain("× 100");
    expect(worst.formula).toContain("× 100 = −30,27 %");
    expect(set.key_figures.map((figure) => [figure.role, figure.value])).toEqual([
      ["titular", "−10,5 %"],
      ["clave", "−30,3 %"],
      ["clave", "73,1 %"],
    ]);
    expect(set.key_figures[1]?.compare).toBe("$363,4 M en 1.er trim. 2026 → $253,4 M en 2.º trim. 2026");
    expect(set.key_figures[2]?.compare).toBe("−$110,0 M de la caída total");
    expect(set.certainty.label).toBe("Dato medido");
  });

  it("ningún texto visible usa T1/T2 ni fórmulas; cada cifra clave apunta a su hallazgo", () => {
    for (const intent of ["quantitative", "contrast", "reliability", "integrated"] as const) {
      const set = buildFindings(intent, "¿Qué pasó con las ventas de Brío y su promoción?", facts, chunks);
      const visible = [set.conclusion, set.certainty.detail, ...set.key_figures.flatMap((f) => [f.label, f.value, f.compare])];
      for (const text of [...visible, ...set.findings.map((finding) => finding.text)]) {
        expect(text, intent).not.toMatch(/\bT[12]\b|Δ|× 100|cuarentena/);
      }
      expect(set.key_figures.length, intent).toBeLessThanOrEqual(3);
      for (const figure of set.key_figures) {
        expect(set.findings.some((finding) => finding.id === figure.finding_id), intent).toBe(true);
        expect(facts.calc_ids, intent).toContain(figure.calc_id);
      }
    }
  });

  it("con filtro de región compara contra la marca completa, no contra la región sola", () => {
    const sur = computeFacts(clean, report, { brand: "Brío", region: "Sur" });
    const integrated = buildFindings("integrated", "¿Por qué cayó Brío en el Sur?", sur, chunks, { wide: facts });
    const share = integrated.findings.find((finding) => finding.calc_ids.includes("decline_share"))!;
    expect(share.text).toContain("73,09 %");
    expect(integrated.findings.map((finding) => finding.text).join(" ")).not.toContain("100,00 %");
    expect(integrated.conclusion).toMatch(/^Las ventas netas de Brío en Sur bajaron 30,3 % \(−\$110,0 M\)/);
    expect(integrated.key_figures.map((figure) => figure.value)).toEqual(["−30,3 %", "73,1 %"]);

    const contrast = buildFindings("contrast", "¿Es cierto lo que dice el reporte comercial sobre la región Sur?", sur, chunks, { wide: facts });
    expect(contrast.conclusion).toBe(
      "No del todo: el reporte comercial dice que Centro es la región con mayor caída, pero es Sur (−30,3 %).",
    );
    const observed = contrast.claims.find((claim) => claim.kind === "variacion_reportada" && claim.region === "Sur")!;
    expect(observed.observed).toContain("la mayor caída de las 5 regiones");
    expect(contrast.claims.every((claim) => claim.region === "Sur" || claim.kind !== "variacion_reportada")).toBe(true);
    expect(contrast.findings.map((finding) => finding.text).join(" ")).not.toMatch(/puesto 1 de 1|La caída total es −30/);
  });

  it("dice 'variación más baja' y no 'caída' cuando todo crece", () => {
    const nativa = computeFacts(clean, report, { brand: "Nativa" });
    const set = buildFindings("quantitative", "¿Qué región cayó más en Nativa?", nativa, chunks);
    expect(set.conclusion).toContain("subieron");
    expect(set.conclusion).toContain("la de variación más baja es");
    expect(set.conclusion).not.toMatch(/mayor ca[ií]da/);
  });

  it("el prompt entrega hallazgos y evidencia, nunca el JSON crudo ni el fragmento inyectado", () => {
    const set = buildFindings("contrast", "¿Es consistente el reporte?", facts, chunks);
    const prompt = buildUserPrompt("¿Es consistente el reporte?", "contrast", set, promptEvidence(set, [], chunks));
    expect(prompt).toContain("[F1]");
    expect(prompt).toContain("REP-01");
    expect(prompt).not.toContain("monthlyByRegion");
    expect(prompt).not.toContain("OC-EXT-06");
  });
});

describe("síntesis del LLM verificada", () => {
  it("conserva la síntesis atribuible y descarta solo la oración inventada", async () => {
    const { draft } = await run("¿Qué región cayó más en Brío?", "quantitative", {
      answer: "Sur es la región más afectada [F1]. La caída llegó al 47 %.",
      finding_ids: ["F1"],
      hypotheses: [],
      insufficient: [],
      caveats: [],
      security_flags: [],
    });
    expect(draft.answer).toBe("Sur es la región más afectada [F1].");
    expect(draft.dropped).toHaveLength(1);
    expect(draft.dropped[0]?.reason).toMatch(/cifra no verificable/);
  });

  it("detecta la contradicción del reporte aunque el LLM la redacte mal", async () => {
    const query = "¿Son consistentes las principales conclusiones del reporte comercial con los datos de ventas?";
    const { draft } = await run(query, "contrast", {
      answer: "El reporte sugiere que el deterioro se concentra en Sur. Hay discrepancias que revisar [F3].",
      finding_ids: ["F3"],
      hypotheses: [],
      insufficient: [],
      caveats: [],
      security_flags: [],
    });
    expect(draft.conclusion).toBe(
      "No del todo: el reporte comercial dice que Centro es la región con mayor caída, pero es Sur (−30,3 %).",
    );
    expect(draft.certainty?.detail).toBe("Algunas afirmaciones coinciden con los datos y otras los contradicen; otras no se pueden comprobar con ventas. Cada una está en «Ver detalle».");
    const verdict = (id: string, kind: string) =>
      draft.claims.find((claim) => claim.source_id === id && claim.kind === kind)?.verdict;
    expect(verdict("REP-01", "region_mas_afectada")).toBe("refutada");
    // La tabla regional del PDF original: Centro -23 % y Sur -7 % se refutan;
    // Norte, Oriente y Occidente coinciden con los datos (±1 p.p.).
    const reported = draft.claims.filter((claim) => claim.kind === "variacion_reportada");
    expect(reported.map((claim) => `${claim.claimed.split(":")[0]}:${claim.verdict}`)).toEqual([
      "Centro:refutada", "Sur:refutada", "Norte:soportada", "Oriente:soportada", "Occidente:soportada",
    ]);
    expect(draft.claims.find((claim) => claim.source_id === "REP-02")?.verdict).toBe("no_verificable");
    expect(draft.claims.every((claim) => claim.source === "reporte")).toBe(true);
    expect(draft.answer).not.toContain("se concentra en Sur");
    expect(draft.dropped[0]?.reason).toMatch(/atribución incorrecta/);
  });

  it("en confiabilidad concluye que no hay causalidad y lista los límites", async () => {
    const query =
      "¿Podemos afirmar que las promociones de la competencia causaron la caída de ventas? ¿Qué evidencia lo sustenta o limita?";
    const { draft } = await run(query, "reliability", {
      answer: "Las promociones causaron la caída.",
      finding_ids: [],
      hypotheses: [{ text: "Las promociones podrían haber influido.", evidence_ids: ["INV-04"] }],
      insufficient: [],
      caveats: [],
      security_flags: [],
    });
    expect(draft.conclusion).toMatch(/^No se puede afirmar que las promociones/);
    expect(draft.answer).toBe("");
    expect(draft.dropped[0]?.reason).toMatch(/causalidad/);
    expect(draft.causal?.criteria.map((item) => item.criterion)).toContain("Diseño causal o grupo de control");
    expect(draft.insufficient.length).toBeGreaterThan(0);
    expect(draft.insufficient.filter((item) => item.text.startsWith("No se cumplen"))).toHaveLength(1);
    expect(draft.certainty?.label).toBe("Hipótesis, no demostrada");
    expect(draft.hypotheses[0]?.evidence_ids).toEqual(["INV-04"]);
  });

  it("descarta una hipótesis cuya fuente citada habla de otra región y otro tema", async () => {
    const { draft } = await run("¿Qué temas hay en la región con menos crecimiento?", "integrated", {
      answer: "Hay un empate entre Norte y Occidente [F1].",
      finding_ids: ["F1"],
      hypotheses: [{ text: "Los formatos pequeños en Norte podrían explicar el gasto.", evidence_ids: ["INV-02"] }],
      insufficient: [],
      caveats: [],
      security_flags: [],
    });
    expect(draft.hypotheses).toEqual([]);
    expect(draft.dropped.some((item) => item.reason.includes("no menciona lo afirmado"))).toBe(true);
  });

  it("descarta hipótesis sin una fuente citada válida", async () => {
    const { draft } = await run("¿Qué hallazgos explican el deterioro de Brío?", "integrated", {
      answer: "La caída se concentra en Sur [F1].",
      finding_ids: ["F1"],
      hypotheses: [
        { text: "Podría relacionarse con faltantes.", evidence_ids: ["INV-99"] },
        { text: "Es compatible con faltantes en Sur.", evidence_ids: ["OC-SUR-01"] },
      ],
      insufficient: [],
      caveats: [],
      security_flags: [],
    });
    expect(draft.hypotheses).toEqual([
      { text: "Es compatible con faltantes en Sur.", evidence_ids: ["OC-SUR-01"] },
    ]);
    expect(draft.dropped.some((item) => item.reason.includes("sin fuente"))).toBe(true);
    expect(draft.triangulation.find((row) => row.theme === "disponibilidad")?.reading).toBe("convergente");
  });
});

describe("respuestas cuantitativas según métrica y dimensión", () => {
  it("unidades por presentación: responde con unidades y el formato de mayor caída", () => {
    const set = buildFindings("quantitative", "¿Cuánto cayeron las unidades de Brío por presentación?", facts, chunks, {
      metric: "unidades",
    });
    const familiar = facts.byPresentation.find((row) => row.key === "Familiar")!;
    expect(set.conclusion).toMatch(/^Las unidades vendidas de Brío bajaron .* Por presentación, la que más cayó es Familiar\.$/);
    const card = set.key_figures.find((figure) => figure.calc_id === "presentation")!;
    expect(card.value).toBe("−10,9 %");
    expect(card.compare).toContain(`${new Intl.NumberFormat("es-CO").format(familiar.unitsT1)} uds`);
    expect(set.findings.find((finding) => finding.calc_ids.includes("presentation"))?.text).toContain("−10,86 %");
  });

  it("desglose por canal cuando la pregunta lo pide", () => {
    const set = buildFindings("quantitative", "¿Qué canal cayó más en Brío?", facts, chunks);
    expect(set.conclusion).toMatch(/Por canal, el que más cayó es Moderno\.$/);
  });

  it("un filtro de canal no se desglosa por canal: vuelve a región", () => {
    const moderno = computeFacts(clean, report, { brand: "Nativa", canal: "Moderno" });
    const set = buildFindings("quantitative", "¿Cómo le fue a Nativa en el canal Moderno?", moderno, chunks);
    expect(set.conclusion).toMatch(/^Las ventas netas de Nativa, canal Moderno .* Por región, /);
  });

  it("no publica hipótesis en preguntas cuantitativas", async () => {
    const { draft } = await run("¿Qué región cayó más en Brío?", "quantitative", {
      answer: "Sur concentra la caída [F1].",
      finding_ids: ["F1"],
      hypotheses: [{ text: "Podría relacionarse con faltantes.", evidence_ids: ["OC-SUR-01"] }],
      insufficient: [],
      caveats: [],
      security_flags: [],
    });
    expect(draft.hypotheses).toEqual([]);
  });
});
