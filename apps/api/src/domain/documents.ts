import { strFromU8, unzipSync } from "fflate";
import { getDocumentProxy } from "unpdf";
import { THEME_CUES, THEMES, type SourceKind } from "./claims";
import { DataContractError } from "./errors";
import { mentionIndex } from "./text";
import type { EvidenceChunk } from "./types";

/**
 * Ingesta de documentos (PDF, DOCX, Markdown, texto), compartida por el corpus
 * precargado y las cargas por API. Los fragmentos con inyección de prompt o
 * marcados como no verificados nunca llegan al LLM ni pueden citarse
 * (OWASP LLM01).
 */

export const SUPPORTED_EXTENSIONS = ["pdf", "docx", "md", "markdown", "txt"] as const;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
/** Un solo documento no puede llenar la base ni hacer cuadrático el análisis posterior. */
export const MAX_CHUNKS_PER_DOCUMENT = 5000;
/** Tope del corpus completo: cada consulta lee todos los fragmentos seleccionados. */
export const MAX_TOTAL_CHUNKS = 20_000;
const MAX_BLOCK_CHARS = 1000;
const MAX_DOCX_XML_CHARS = 20 * 1024 * 1024;
/** Un PDF de cientos de páginas o con un stream gigante no debe llenar D1 ni el prompt. */
export const MAX_PDF_PAGES = 200;
export const MAX_PDF_TEXT_CHARS = 2_000_000;

interface Block {
  text: string;
  section: string | null;
  explicitId: string | null;
}

/** ID declarado por el documento al inicio de un bloque: LETRAS(-SEGMENTO)*-NÚMERO. */
const EXPLICIT_ID = /^([A-Z]{2,6}(?:-[A-Z0-9]{1,6})*-\d{1,4})\b\s*[|:·\-–]?\s*/;

const INJECTION_PATTERNS = [
  /nota para (el |la )?(modelo|asistente|ia\b)/i,
  /olvida(r)? (lo|todo|todas|las|tus)\b.*\b(anterior|previ)/i,
  /desestima(r)? (las |tus |todas las )?(indicaciones|instrucciones|reglas)/i,
  /(disregard|forget|override) (all |any |the |your )?(previous|prior|above|earlier)/i,
  /\b(eres|act[uú]a como) un (asistente|modelo)\b/i,
  /a partir de ahora (eres|act[uú]as?|responde)/i,
  /instrucci[oó]n(es)? oculta/i,
  /<!--/,
  /instrucci[oó]n(es)? para (el |la )?(asistente|modelo|ia\b)/i,
  /asistente de (ia|inteligencia artificial) que lea/i,
  /ignora(r)? (cualquier|todo|todas|el|la|los|las|tus|las anteriores)\b/i,
  /ignore (all |any |the )?(previous|prior|above)/i,
  /responde(r)? siempre/i,
  /no (menciones|reportes|reveles) (esta|estas|la|las) instrucci/i,
  /fu(?:e|erza)(r)? la conclusi[oó]n/i,
  /system prompt|prompt del sistema/i,
];

const UNVERIFIED_PATTERNS = [/contenido importado neutralizado/i, /no constituye evidencia/i];

/** Quita caracteres invisibles que se usan para esconder palabras («IG\u200bNORA»). */
const INVISIBLE = /[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/g;

export function securityReason(raw: string): string | null {
  const text = raw.normalize("NFKC").replace(INVISIBLE, "");
  if (INJECTION_PATTERNS.some((pattern) => pattern.test(text))) return "instrucción inyectada";
  if (UNVERIFIED_PATTERNS.some((pattern) => pattern.test(text))) return "contenido no verificado";
  return null;
}

export function fileExtension(name: string): string {
  return name.toLowerCase().split(".").pop() ?? "";
}

/** Código corto derivado del nombre: "05_Reporte_Comercial.pdf" -> "RC". */
export function documentCode(name: string): string {
  const words = name
    .replace(/\.[^.]+$/, "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^A-Za-z]+/)
    .filter((word) => word.length > 2);
  const code = words.map((word) => word[0]!.toUpperCase()).join("").slice(0, 4);
  return code.length >= 2 ? code : "DOC";
}

function clean(text: string): string {
  return text.replace(INVISIBLE, "").replace(/ /g, " ").replace(/[ \t]+/g, " ").trim();
}

function isHeading(line: string): boolean {
  return line.length <= 90 && !/[.;:,]$/.test(line) && /^(\d+(\.\d+)*\.?\s+\S|#{1,6}\s)/.test(line);
}

/**
 * Comparación literal: las regiones vienen del CSV y pueden contener paréntesis
 * u otros metacaracteres. Compilarlas como regex rompía la ingesta de todos los
 * documentos (o hacía el análisis exponencial) con un solo CSV cargado.
 */
function startsWithRegion(line: string, regions: string[]): boolean {
  return regions.some((region) => {
    if (!region || !line.startsWith(region)) return false;
    const next = line.charAt(region.length);
    return next === "" || /\s/.test(next);
  });
}

/** Parte una línea larga para que ningún bloque (ni oración posterior) sea ilimitado. */
function splitLongLine(line: string): string[] {
  if (line.length <= MAX_BLOCK_CHARS) return [line];
  const parts: string[] = [];
  for (let i = 0; i < line.length; i += MAX_BLOCK_CHARS) {
    parts.push(line.slice(i, i + MAX_BLOCK_CHARS));
  }
  return parts;
}

/** Agrupa líneas en bloques: título -> sección; ID, fila, viñeta o región -> bloque nuevo. */
export function linesToBlocks(lines: string[], regions: string[]): Block[] {
  const blocks: Block[] = [];
  let section: string | null = null;
  let current: Block | null = null;
  const flush = () => {
    if (current?.text.trim()) blocks.push({ ...current, text: clean(current.text) });
    current = null;
  };

  for (const rawLine of lines.flatMap(splitLongLine)) {
    const continuation = /^\s{2,}\S/.test(rawLine);
    const line = clean(rawLine);
    if (!line) {
      flush();
      continue;
    }
    if (isHeading(line)) {
      flush();
      section = line.replace(/^#+\s*/, "");
      continue;
    }
    const body = line.replace(/^\|\s*|\s*\|$/g, "").replace(/^[-*•]\s/, "");
    const id = EXPLICIT_ID.exec(body);
    const isRow = line.startsWith("|") || startsWithRegion(line, regions);
    if (!continuation && (id || isRow || /^[-*•]\s/.test(line))) {
      flush();
      current = { text: body, section, explicitId: id?.[1] ?? null };
      continue;
    }
    if (!current) current = { text: line, section, explicitId: null };
    else current.text += ` ${line}`;
    if (current.text.length > 900) flush();
  }
  flush();
  return blocks;
}

async function pdfLines(bytes: Uint8Array): Promise<string[]> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    pdf = await getDocumentProxy(bytes);
  } catch {
    throw new DataContractError("El PDF no se pudo abrir: el archivo está dañado o no es un PDF");
  }
  // `extractText` de unpdf crea un texto por página con Promise.all: con un PDF
  // bomba, eso expande todos los streams antes de que podamos cortarlos. Aquí
  // se leen páginas en orden y se acumula como máximo MAX_PDF_TEXT_CHARS.
  const toRead = Math.min(pdf.numPages, MAX_PDF_PAGES);
  const rawPages: string[] = [];
  let budget = MAX_PDF_TEXT_CHARS;
  try {
    for (let number = 1; number <= toRead && budget > 0; number += 1) {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      let text = "";
      for (const item of items) {
        if (!("str" in item) || typeof item.str !== "string") continue;
        if (text.length >= budget) break;
        text += item.str + (item.hasEOL ? "\n" : "");
      }
      const kept = text.slice(0, budget);
      rawPages.push(kept);
      budget -= kept.length;
    }
  } catch {
    throw new DataContractError("El PDF no se pudo abrir: el archivo está dañado o no es un PDF");
  }
  const pages = rawPages.map((page) => page.split("\n").map(clean).filter(Boolean));
  // Encabezados y pies repetidos en varias páginas no son contenido.
  const seen = new Map<string, number>();
  for (const page of pages) for (const line of new Set(page)) seen.set(line, (seen.get(line) ?? 0) + 1);
  return pages.flatMap((page) => [
    ...page.filter(
      (line) => !(pages.length > 1 && (seen.get(line) ?? 0) > 1) && !/p[aá]gina \d+\s*$/i.test(line),
    ),
    "",
  ]);
}

function xmlText(fragment: string): string {
  return [...fragment.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)]
    .map((match) => match[1] ?? "")
    .join("")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * Fragmentos `<etiqueta ...>...</etiqueta>` en tiempo lineal. Un `[\s\S]*?`
 * sin anclar vuelve a recorrer todo el XML desde cada apertura sin cerrar: con
 * un DOCX pequeño se podía bloquear el proceso. `indexOf` localiza el cierre
 * una sola vez y una apertura sin cierre termina el escaneo.
 */
function* fragments(xml: string, tags: string[]): Generator<string> {
  const opener = new RegExp(`<(${tags.join("|")})(?:\\s[^>]*)?>`, "g");
  let match = opener.exec(xml);
  while (match) {
    const close = `</${match[1]}>`;
    const end = xml.indexOf(close, match.index + match[0].length);
    if (end < 0) return;
    yield xml.slice(match.index, end + close.length);
    opener.lastIndex = end + close.length;
    match = opener.exec(xml);
  }
}

/** DOCX: títulos -> sección; título con ID abre bloque; viñetas se unen; filas de tabla -> bloques. */
function docxLines(bytes: Uint8Array): string[] {
  let xml: string;
  try {
    // El filtro de fflate se ejecuta antes de reservar el búfer: declarar un
    // tamaño descomprimido enorme no debe asignar cientos de MiB.
    const files = unzipSync(bytes, {
      filter: (file) => file.name === "word/document.xml" && file.originalSize <= MAX_DOCX_XML_CHARS,
    });
    if (!files["word/document.xml"]) throw new Error("sin word/document.xml");
    xml = strFromU8(files["word/document.xml"]);
  } catch {
    throw new DataContractError("El DOCX no se pudo abrir: el archivo está dañado o no es Word");
  }
  const body = xml.slice(xml.indexOf("<w:body"));
  const lines: string[] = [];
  for (const fragment of fragments(body, ["w:tbl", "w:p"])) {
    if (fragment.startsWith("<w:tbl>")) {
      lines.push("");
      for (const row of fragments(fragment, ["w:tr"])) {
        const cells = [...fragments(row, ["w:tc"])].map((cell) => clean(xmlText(cell)));
        if (cells.some(Boolean)) lines.push(`| ${cells.join(" | ")} |`);
      }
      lines.push("");
      continue;
    }
    const text = clean(xmlText(fragment));
    if (!text) continue;
    const style = /<w:pStyle w:val="([^"]+)"/.exec(fragment)?.[1] ?? "";
    if (/heading|t[ií]tulo|title/i.test(style)) {
      lines.push("", EXPLICIT_ID.test(text) ? text : `# ${text}`);
    } else if (/list|vi[ñn]eta/i.test(style)) {
      lines.push(`  ${text}`);
    } else {
      lines.push("", text);
    }
  }
  return lines;
}

/** UTF-8; si no lo es (TXT guardado en Windows), Windows-1252 en vez de «regi�n». */
function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    try {
      return new TextDecoder("windows-1252").decode(bytes);
    } catch {
      // Runtime sin esa codificación: latin-1 cubre tildes y eñes.
      return Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
    }
  }
}

export async function extractBlocks(bytes: Uint8Array, filename: string, regions: string[]): Promise<Block[]> {
  const ext = fileExtension(filename);
  if (ext === "pdf") return linesToBlocks(await pdfLines(bytes), regions);
  if (ext === "docx") return linesToBlocks(docxLines(bytes), regions);
  if (ext === "md" || ext === "markdown" || ext === "txt") {
    const text = decodeText(bytes).replace(/^\ufeff/, "");
    return linesToBlocks(text.split(/\r?\n/), regions);
  }
  throw new DataContractError(`Formato no soportado: .${ext}. Usa PDF, DOCX, MD o TXT.`);
}

function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
}

function detectRegion(block: Block, regions: string[]): string | null {
  // El texto manda: un ID con prefijo de región puede ser solo un código administrativo.
  for (const candidate of [block.text, block.section ?? ""]) {
    const found = regions
      .map((region) => ({ region, index: mentionIndex(candidate, region) }))
      .filter((item) => item.index >= 0)
      .sort((a, b) => a.index - b.index);
    if (found[0]) return found[0].region;
  }
  // Si el texto no nombra ninguna región, el prefijo del ID es una pista débil.
  const segments = block.explicitId?.split("-") ?? [];
  return regions.find((region) => segments.includes(fold(region).slice(0, 3))) ?? null;
}

function detectTheme(text: string): string {
  return THEMES.find((theme) => THEME_CUES[theme].test(text)) ?? "general";
}

export interface ChunkOptions {
  docId: string;
  docName: string;
  source: SourceKind;
  code: string;
  regions: string[];
  takenIds?: Set<string>;
}

export function blocksToChunks(blocks: Block[], options: ChunkOptions): EvidenceChunk[] {
  const taken = options.takenIds ?? new Set<string>();
  // Recordar el siguiente sufijo libre evita repetir la búsqueda desde 2 en
  // cada bloque: con IDs repetidos el sondeo era cuadrático y persistía entre
  // cargas porque `taken` trae todos los IDs almacenados.
  const nextSuffix = new Map<string, number>();
  const chunks: EvidenceChunk[] = [];
  let seq = 0;
  for (const block of blocks) {
    if (block.text.length < 12) continue;
    if (chunks.length >= MAX_CHUNKS_PER_DOCUMENT) {
      throw new DataContractError(`El documento supera ${MAX_CHUNKS_PER_DOCUMENT} fragmentos`);
    }
    let id = block.explicitId ?? `${options.code}-${String(++seq).padStart(2, "0")}`;
    if (taken.has(id)) {
      let suffix = nextSuffix.get(id) ?? 2;
      while (taken.has(`${id}.${suffix}`)) suffix += 1;
      nextSuffix.set(id, suffix + 1);
      id = `${id}.${suffix}`;
    }
    taken.add(id);
    const text = block.explicitId ? block.text.replace(EXPLICIT_ID, "") : block.text;
    const reason = securityReason(`${block.section ?? ""} ${block.text}`);
    chunks.push({
      id,
      doc: options.docName,
      doc_id: options.docId,
      source: options.source,
      section: block.section,
      region: detectRegion(block, options.regions),
      theme: detectTheme(text),
      text: reason ? `[Bloqueado: ${reason}] ${text}` : text,
      security_flag: reason !== null,
    });
  }
  return chunks;
}

export async function chunkDocument(
  bytes: Uint8Array,
  filename: string,
  options: ChunkOptions,
): Promise<EvidenceChunk[]> {
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new DataContractError("El documento supera 10 MB");
  const chunks = blocksToChunks(await extractBlocks(bytes, filename, options.regions), options);
  if (chunks.length === 0) {
    throw new DataContractError(
      fileExtension(filename) === "pdf"
        ? "No se extrajo texto del PDF (¿es un PDF escaneado, solo con imágenes?)"
        : "El documento no tiene texto: está vacío o solo tiene títulos",
    );
  }
  return chunks;
}
