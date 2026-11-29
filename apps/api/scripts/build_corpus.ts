/**
 * Construye el corpus precargado desde data/raw/ con el extractor compartido
 * con POST /api/documents. Salida: src/data/evidence.json (fragmentos) y
 * src/data/documents.json (metadatos). Uso: npm run corpus -w @quala/api
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { BASE_DIMENSIONS } from "../src/domain/catalog";
import { chunkDocument, documentCode } from "../src/domain/documents";
import type { DocumentMeta } from "../src/domain/document_store";
import type { EvidenceChunk } from "../src/domain/types";

const ROOT = resolve(import.meta.dirname, "../../..");
const RAW = resolve(ROOT, "data/raw");
const OUT = resolve(ROOT, "apps/api/src/data");

interface Entry {
  file: string;
  name: string;
  source: EvidenceChunk["source"];
}

const config = JSON.parse(readFileSync(resolve(RAW, "documents.json"), "utf8")) as { documents: Entry[] };
const taken = new Set<string>();
const chunks: EvidenceChunk[] = [];
const documents: DocumentMeta[] = [];

for (const entry of config.documents) {
  const bytes = new Uint8Array(readFileSync(resolve(RAW, entry.file)));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const id = `doc-${sha256.slice(0, 12)}`;
  const code = documentCode(entry.file);
  const docChunks = await chunkDocument(bytes, entry.file, {
    docId: id,
    docName: entry.name,
    source: entry.source,
    code,
    regions: BASE_DIMENSIONS.regions,
    takenIds: taken,
  });
  chunks.push(...docChunks);
  documents.push({
    id,
    name: entry.name,
    file: entry.file,
    source: entry.source,
    code,
    sha256,
    bytes: bytes.byteLength,
    created_at: "2026-01-01T00:00:00.000Z",
    chunk_count: docChunks.length,
    flagged_count: docChunks.filter((chunk) => chunk.security_flag).length,
    built_in: true,
  });
  console.log(`${entry.file}: ${docChunks.length} fragmentos (${code})`);
}

writeFileSync(resolve(OUT, "evidence.json"), `${JSON.stringify(chunks, null, 2)}\n`);
writeFileSync(resolve(OUT, "documents.json"), `${JSON.stringify(documents, null, 2)}\n`);
console.log(`OK: ${documents.length} documentos, ${chunks.length} fragmentos, ${chunks.filter((c) => c.security_flag).length} bloqueados`);
