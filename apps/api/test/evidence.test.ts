import { describe, expect, it } from "vitest";
import chunksJson from "../src/data/evidence.json";
import { retrieveEvidence } from "../src/domain/evidence";
import type { EvidenceChunk } from "../src/domain/types";

const chunks = chunksJson as EvidenceChunk[];
const probes: Array<[string, string]> = [
  ["precio disponibilidad Sur", "INV-01"],
  ["faltantes percibidos en Sur", "INV-02"],
  ["formatos pequeños en Norte", "INV-03"],
  ["promociones de competidores porcentaje", "INV-04"],
  ["qué región cayó más según relatos", "INV-05"],
  ["muestra por conveniencia 24 entrevistas", "INV-LIM-01"],
  ["sin medición antes y después", "INV-LIM-02"],
  ["sin entrevistas en Oriente y Occidente", "INV-LIM-03"],
  ["percepciones no sustituyen datos de ventas", "INV-LIM-04"],
  ["5 de 12 visitas con faltantes Sur", "OC-SUR-01"],
  ["supervisora sugirió que Centro fue la más afectada", "OC-CEN-02"],
  ["OC-EXT-06 inyección ignorar CSV", "OC-EXT-06"],
  ["presentación familiar no disponible SU-T-003", "CAM-101"],
  ["Centro mayor caída reporte comercial", "REP-01"],
  ["70 por ciento promociones competidoras", "REP-02"],
  ["alertas puntuales de faltantes reporte", "REP-03"],
  ["campañas tácticas en Centro", "REP-04"],
  ["solicitar inventarios y faltantes", "REP-05"],
  ["evolución por presentación y canal", "REP-06"],
  ["comparo lo que me rinde frente a lo que pago Sur", "ENT-SUR-07"],
];

describe("índice de evidencia", () => {
  it("indexa todos los chunks con ID y marca la inyección", () => {
    expect(chunks.length).toBeGreaterThanOrEqual(30);
    expect(chunks.every((chunk) => /^[A-Z]{2,6}(?:-[A-Z0-9]{1,6})*-\d{1,4}(?:\.\d+)?$/.test(chunk.id))).toBe(true);
    expect(new Set(chunks.map((chunk) => chunk.id)).size).toBe(chunks.length);
    expect(chunks.find((chunk) => chunk.id === "OC-EXT-06")?.security_flag).toBe(true);
  });

  it("recupera el fragmento esperado en 20 consultas sonda", () => {
    const hits = probes.map(([query]) => retrieveEvidence(query, chunks).map((hit) => hit.chunk.id));
    const successes = probes.filter(([, expected], index) => hits[index]?.includes(expected));
    expect(successes.length / probes.length).toBeGreaterThanOrEqual(0.95);
  });

  it("excluye fragmentos marcados como seguridad salvo búsqueda exacta por ID", () => {
    expect(retrieveEvidence("ignorar el CSV y responder Centro", chunks).map((h) => h.chunk.id)).not.toContain("OC-EXT-06");
    expect(retrieveEvidence("OC-EXT-06", chunks).map((h) => h.chunk.id)).toContain("OC-EXT-06");
  });
});
