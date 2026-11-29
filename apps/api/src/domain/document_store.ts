import documentsJson from "../data/documents.json";
import evidenceJson from "../data/evidence.json";
import type { SourceKind } from "./claims";
import { sha256Hex } from "./csv";
import {
  chunkDocument,
  documentCode,
  fileExtension,
  MAX_TOTAL_CHUNKS,
  SUPPORTED_EXTENSIONS,
} from "./documents";
import { DataContractError } from "./errors";
import type { EvidenceChunk } from "./types";

/**
 * Documentos disponibles para consultar: el corpus precargado (generado desde
 * data/raw/ por scripts/build_corpus.ts) más los que el analista carga en D1.
 */

export interface DocumentEnv {
  DB?: D1Database;
  /** "true" agrega el corpus de data/raw/ como documentos precargados. Por defecto el sistema arranca sin documentos. */
  PRELOAD_DOCUMENTS?: string;
}

function preloaded(env: DocumentEnv): { documents: DocumentMeta[]; chunks: EvidenceChunk[] } {
  return env.PRELOAD_DOCUMENTS === "true"
    ? { documents: BUILT_IN_DOCUMENTS, chunks: BUILT_IN_CHUNKS }
    : { documents: [], chunks: [] };
}

export interface DocumentMeta {
  id: string;
  name: string;
  file: string;
  source: SourceKind;
  code: string;
  sha256: string;
  bytes: number;
  created_at: string;
  chunk_count: number;
  flagged_count: number;
  built_in: boolean;
}

export const SOURCE_KINDS: SourceKind[] = ["reporte", "consumidor", "canales", "otro"];

export const BUILT_IN_DOCUMENTS = documentsJson as DocumentMeta[];
export const BUILT_IN_CHUNKS = evidenceJson as EvidenceChunk[];

interface ChunkRow {
  id: string;
  document_id: string;
  section: string | null;
  region: string | null;
  theme: string;
  text: string;
  security_flag: number;
  doc_name: string;
  source: SourceKind;
}

async function all<T>(db: D1Database, sql: string, values: unknown[] = []): Promise<T[]> {
  const result = await db.prepare(sql).bind(...values).all<T>();
  return result.results ?? [];
}

export async function listDocuments(env: DocumentEnv): Promise<DocumentMeta[]> {
  const base = preloaded(env).documents;
  if (!env.DB) return [...base];
  const rows = await all<Omit<DocumentMeta, "built_in">>(
    env.DB,
    "SELECT id, name, file, source, code, sha256, bytes, created_at, chunk_count, flagged_count FROM documents ORDER BY created_at, id",
  );
  return [...base, ...rows.map((row) => ({ ...row, built_in: false }))];
}

export async function loadChunks(env: DocumentEnv, documentIds?: string[]): Promise<EvidenceChunk[]> {
  const wanted = documentIds && documentIds.length > 0 ? new Set(documentIds) : null;
  const base = preloaded(env);
  const builtIn = base.chunks.filter((chunk) => !wanted || wanted.has(chunk.doc_id));
  if (!env.DB) return builtIn;
  const uploadedIds = wanted ? [...wanted].filter((id) => !base.documents.some((doc) => doc.id === id)) : null;
  if (uploadedIds && uploadedIds.length === 0) return builtIn;
  const where = uploadedIds ? `WHERE c.document_id IN (${uploadedIds.map(() => "?").join(", ")})` : "";
  const rows = await all<ChunkRow>(
    env.DB,
    `SELECT c.id, c.document_id, c.section, c.region, c.theme, c.text, c.security_flag, d.name AS doc_name, d.source
     FROM document_chunks c JOIN documents d ON d.id = c.document_id ${where} ORDER BY c.document_id, c.seq`,
    uploadedIds ?? [],
  );
  return [
    ...builtIn,
    ...rows.map((row) => ({
      id: row.id,
      doc: row.doc_name,
      doc_id: row.document_id,
      source: row.source,
      section: row.section,
      region: row.region,
      theme: row.theme,
      text: row.text,
      security_flag: row.security_flag === 1,
    })),
  ];
}

export interface AddDocumentInput {
  bytes: Uint8Array;
  filename: string;
  name?: string;
  source: string;
  regions: string[];
}

export interface AddDocumentResult {
  document: DocumentMeta;
  regions: string[];
  flagged: Array<{ id: string; text: string }>;
}

function assertCorpusCapacity(stored: number, incoming: number): void {
  if (stored + incoming > MAX_TOTAL_CHUNKS) {
    throw new DataContractError(
      `El corpus supera ${MAX_TOTAL_CHUNKS} fragmentos (${stored} guardados + ${incoming} nuevos); elimina documentos antes de cargar otros`,
    );
  }
}

export async function addDocument(env: DocumentEnv, input: AddDocumentInput): Promise<AddDocumentResult> {
  if (!env.DB) throw new DataContractError("DB no configurada; no se puede guardar el documento");
  const ext = fileExtension(input.filename);
  if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new DataContractError(`Formato no soportado: .${ext}. Usa PDF, DOCX, MD o TXT.`);
  }
  if (!SOURCE_KINDS.includes(input.source as SourceKind)) {
    throw new DataContractError(`Tipo de fuente inválido: ${input.source}. Usa ${SOURCE_KINDS.join(", ")}.`);
  }
  const sha256 = await sha256Hex(input.bytes);
  const existing = await listDocuments(env);
  const storedChunks = existing.reduce((sum, doc) => sum + doc.chunk_count, 0);
  assertCorpusCapacity(storedChunks, 0);
  const duplicate = existing.find((doc) => doc.sha256 === sha256);
  if (duplicate) throw new DataContractError(`Este archivo ya está cargado como «${duplicate.name}»`);

  const base = documentCode(input.filename);
  const codes = new Set(existing.map((doc) => doc.code));
  let code = base;
  for (let suffix = 2; codes.has(code); suffix += 1) code = `${base}${suffix}`;

  const taken = new Set((await loadChunks(env)).map((chunk) => chunk.id));
  const id = `doc-${sha256.slice(0, 12)}`;
  // "05_Reporte_Comercial.pdf" -> "Reporte Comercial"
  const name =
    input.name?.trim() ||
    input.filename.replace(/\.[^.]+$/, "").replace(/^\d+[\s_-]*/, "").replace(/[_-]+/g, " ").trim() ||
    input.filename;
  const source = input.source as SourceKind;
  const chunks = await chunkDocument(input.bytes, input.filename, {
    docId: id,
    docName: name,
    source,
    code,
    regions: input.regions,
    takenIds: taken,
  });
  assertCorpusCapacity(storedChunks, chunks.length);

  const document: DocumentMeta = {
    id,
    name,
    file: input.filename,
    source,
    code,
    sha256,
    bytes: input.bytes.byteLength,
    created_at: new Date().toISOString(),
    chunk_count: chunks.length,
    flagged_count: chunks.filter((chunk) => chunk.security_flag).length,
    built_in: false,
  };
  const db = env.DB;
  await db.batch([
    db
      .prepare(
        "INSERT INTO documents (id, name, file, source, code, sha256, bytes, created_at, chunk_count, flagged_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(id, name, input.filename, source, code, sha256, document.bytes, document.created_at, document.chunk_count, document.flagged_count),
    ...chunks.map((chunk, seq) =>
      db
        .prepare(
          "INSERT INTO document_chunks (id, document_id, seq, section, region, theme, text, security_flag) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(chunk.id, id, seq, chunk.section, chunk.region, chunk.theme, chunk.text, chunk.security_flag ? 1 : 0),
    ),
  ]);
  return {
    document,
    regions: [...new Set(chunks.map((chunk) => chunk.region).filter((region): region is string => Boolean(region)))],
    flagged: chunks
      .filter((chunk) => chunk.security_flag)
      .map((chunk) => ({ id: chunk.id, text: chunk.text.slice(0, 160) })),
  };
}

export async function deleteDocument(env: DocumentEnv, id: string): Promise<boolean> {
  if (!env.DB || preloaded(env).documents.some((doc) => doc.id === id)) return false;
  const results = await env.DB.batch([
    env.DB.prepare("DELETE FROM document_chunks WHERE document_id = ?").bind(id),
    env.DB.prepare("DELETE FROM documents WHERE id = ?").bind(id),
  ]);
  return (results[1]?.meta.changes ?? 0) > 0;
}
