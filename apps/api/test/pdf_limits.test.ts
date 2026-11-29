import { beforeEach, describe, expect, it, vi } from "vitest";

const { getPage } = vi.hoisted(() => ({ getPage: vi.fn() }));

vi.mock("unpdf", () => ({
  getDocumentProxy: vi.fn(async () => ({ numPages: 1000, getPage })),
}));

import { chunkDocument, MAX_PDF_PAGES, MAX_PDF_TEXT_CHARS } from "../src/domain/documents";

const options = { docId: "bomba", docName: "bomba", source: "reporte" as const, code: "BM", regions: [] };
const bytes = new Uint8Array([1, 2, 3]);

beforeEach(() => {
  getPage.mockReset();
});

describe("topes de extracción de PDF", () => {
  it("lee como máximo MAX_PDF_PAGES páginas", async () => {
    getPage.mockImplementation(async (number: number) => ({
      getTextContent: async () => ({
        items: [{ str: `Página ${number}: Fuente Norte vende más que Sur en 2026`, hasEOL: true }],
      }),
    }));
    const chunks = await chunkDocument(bytes, "largo.pdf", options);
    expect(getPage).toHaveBeenCalledTimes(MAX_PDF_PAGES);
    expect(chunks.length).toBeGreaterThan(0);
  });

  it("recorta un stream con millones de caracteres", async () => {
    getPage.mockImplementation(async () => ({
      getTextContent: async () => ({ items: [{ str: "x".repeat(3_000_000), hasEOL: true }] }),
    }));
    const chunks = await chunkDocument(bytes, "bomba.pdf", options);
    expect(getPage).toHaveBeenCalledTimes(1);
    expect(chunks.reduce((sum, chunk) => sum + chunk.text.length, 0)).toBeLessThanOrEqual(MAX_PDF_TEXT_CHARS);
  });
});
