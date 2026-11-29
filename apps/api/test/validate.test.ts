import { describe, expect, it } from "vitest";
import type { AnswerDraft, DroppedSentence } from "../src/domain/answer_schema";
import { computeFacts } from "../src/domain/analytics";
import { extractClaims } from "../src/domain/claims";
import { retrieveEvidence } from "../src/domain/evidence";
import { buildFindings } from "../src/domain/findings";
import { normalizeSales } from "../src/domain/quality";
import {
  collectNumbers,
  groundText,
  sentenceProblem,
  validateAnswer,
  type GroundingContext,
} from "../src/domain/validate";
import salesJson from "../src/data/sales.json";
import manifestJson from "../src/data/manifest.json";
import chunksJson from "../src/data/evidence.json";
import type { DataManifest, EvidenceChunk, RawSale } from "../src/domain/types";

const manifest = manifestJson as DataManifest;
const { clean, report } = normalizeSales(salesJson as RawSale[], {
  bomDetected: manifest.bom_detected,
});
const facts = computeFacts(clean, report, { brand: "Brío" });
const chunks = chunksJson as EvidenceChunk[];
const hits = retrieveEvidence("Sur caída precios disponibilidad", chunks);
const set = buildFindings("quantitative", "¿Qué región cayó más?", facts, chunks);

function draft(overrides: Partial<AnswerDraft> = {}): AnswerDraft {
  return {
    answer_type: "quantitative",
    conclusion: set.conclusion,
    key_figures: set.key_figures,
    certainty: set.certainty,
    periods: set.periods,
    answer: "Sur concentra la caída [F1].",
    finding_ids: ["F1"],
    findings: set.findings,
    claims: [],
    causal: null,
    triangulation: [],
    hypotheses: [{ text: "Podría haber sensibilidad al precio en Sur.", evidence_ids: ["INV-01"] }],
    insufficient: [],
    caveats: [],
    security_flags: [],
    dropped: [],
    ...overrides,
  };
}

const ctx: GroundingContext = {
  allowedNumbers: collectNumbers([facts, set.findings]),
  regions: facts.byRegion.map((row) => row.key),
  worstRegion: facts.ranking.worstRegion,
  claims: extractClaims(chunks, facts),
  findingIds: new Set(set.findings.map((finding) => finding.id)),
};

describe("validador estructural", () => {
  it("aprueba una respuesta con hallazgos, citas y cifras verificables", () => {
    const result = validateAnswer(draft(), facts, hits, chunks, "quantitative");
    expect(result.reasons).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("rechaza calc_id inventado y número no verificable", () => {
    const result = validateAnswer(
      draft({
        findings: [{ id: "F1", kind: "dato", text: "x", calc_ids: ["total_fake"], evidence_ids: [] }],
        answer: "La caída fue de 999 COP.",
      }),
      facts,
      hits,
      chunks,
      "quantitative",
    );
    expect(result.ok).toBe(false);
    expect(result.reasons.join(" ")).toMatch(/calc_id no existe/);
    expect(result.reasons.join(" ")).toMatch(/número no verificable/);
  });

  it("rechaza evidence_id inventado o marcado como seguridad", () => {
    const result = validateAnswer(
      draft({ hypotheses: [{ text: "Hipótesis.", evidence_ids: ["INV-99", "OC-EXT-06"] }] }),
      facts,
      hits,
      chunks,
      "quantitative",
    );
    expect(result.reasons.join(" ")).toMatch(/no resuelto: INV-99/);
    expect(result.reasons.join(" ")).toMatch(/marcado como seguridad: OC-EXT-06/);
    expect(result.securityFlags).toContain("OC-EXT-06");
  });

  it("bloquea causalidad no respaldada si llegara al final", () => {
    const result = validateAnswer(
      draft({ answer: "El precio causó la caída de Sur." }),
      facts,
      hits,
      chunks,
      "quantitative",
    );
    expect(result.reasons.join(" ")).toMatch(/causalidad no respaldada/);
  });

  it("exige bloque insuficiente para preguntas de confiabilidad", () => {
    const result = validateAnswer(draft({ answer_type: "reliability" }), facts, hits, chunks, "reliability");
    expect(result.reasons.join(" ")).toMatch(/confiabilidad requiere/);
  });

  it("rechaza answer_type que no corresponde a la intención", () => {
    const result = validateAnswer(draft({ answer_type: "reliability" }), facts, hits, chunks, "quantitative");
    expect(result.reasons.join(" ")).toMatch(/no corresponde a la intención/);
  });
});

describe("verificación oración por oración", () => {
  it("descarta una cifra inventada sin tocar el resto del texto", () => {
    const dropped: DroppedSentence[] = [];
    const text = groundText("Sur es la región más afectada [F1]. La caída fue de 47 %.", ctx, dropped);
    expect(text).toBe("Sur es la región más afectada [F1].");
    expect(dropped[0]?.reason).toMatch(/cifra no verificable/);
  });

  it("acepta cifras copiadas de los hallazgos con formato es-CO", () => {
    const sur = facts.byRegion.find((row) => row.key === "Sur")!;
    const formatted = new Intl.NumberFormat("es-CO").format(sur.T1);
    expect(sentenceProblem(`Sur pasó de $${formatted} a menos.`, ctx)).toBeNull();
  });

  it("descarta causalidad afirmada como hecho pero acepta la hipótesis", () => {
    expect(sentenceProblem("Las promociones causaron la caída.", ctx)).toMatch(/causalidad/);
    expect(sentenceProblem("El porcentaje del reporte coincide con los datos.", ctx)).toMatch(/refutada/);
    expect(sentenceProblem("Las promociones podrían explicar parte de la caída.", ctx)).toBeNull();
  });

  it("detecta contradicción con el ranking aunque aparezca un 'no'", () => {
    expect(sentenceProblem("Centro tuvo la mayor caída; no hay duda de ello.", ctx)).toMatch(
      /contradice el ranking/,
    );
  });

  it("detecta una atribución falsa al reporte comercial", () => {
    expect(sentenceProblem("El reporte sugiere que el deterioro se concentra en Sur.", ctx)).toMatch(
      /atribución incorrecta: \S+ señala a Centro/,
    );
    expect(
      sentenceProblem("El reporte afirma que Centro tuvo la mayor caída, pero los datos muestran Sur.", ctx),
    ).toBeNull();
  });

  it("elimina referencias a hallazgos inexistentes", () => {
    const dropped: DroppedSentence[] = [];
    expect(groundText("Sur lidera la caída [F99][F1].", ctx, dropped)).toBe("Sur lidera la caída [F1].");
  });
});
