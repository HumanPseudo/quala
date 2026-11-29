import { comparePeriods, comparisonOptions, defaultComparison, describePeriod, ofPeriod, type PeriodName } from "../../../api/src/domain/periods";
// En local la API corre en :8787; detrás del túnel se sirve en el mismo dominio bajo /api.
const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const API = (import.meta.env.PUBLIC_API_BASE_URL || (LOCAL ? "http://localhost:8787" : location.origin)).replace(/\/$/, "");

type Verdict = "soportada" | "refutada" | "no_verificable";
interface Finding { id: string; kind: string; text: string; calc_ids: string[]; evidence_ids: string[]; formula?: string }
interface KeyFigure { role: "titular" | "clave"; label: string; value: string; direction: "baja" | "sube" | "sin cambio" | null; compare: string; how: string; finding_id: string; calc_id: string }
interface Certainty { level: "medido" | "contrastado" | "hipotesis" | "fuera_de_alcance"; label: string; detail: string }
interface Claim { id: string; source_id: string; source: string; kind: string; statement: string; claimed: string; observed: string; verdict: Verdict; rationale: string; region?: string | null }
interface Criterion { criterion: string; status: "a_favor" | "en_contra" | "sin_datos"; detail: string; evidence_ids: string[] }
interface TriRow { theme: string; sources: Record<string, string[]>; regions: Array<{ region: string; pct: number | null }>; data_signal: string; reading: string }
interface Cited { text: string; evidence_ids: string[] }
interface Answer {
  answer_type: string; conclusion: string; answer: string;
  key_figures: KeyFigure[]; certainty: Certainty | null; periods: { t1: string; t2: string } | null; findings: Finding[]; claims: Claim[];
  causal: { conclusion: string; criteria: Criterion[] } | null; triangulation: TriRow[];
  hypotheses: Cited[]; insufficient: Cited[]; caveats: string[]; security_flags: string[];
  dropped: Array<{ text: string; reason: string }>;
}
interface Evidence { id: string; text: string; source: string; source_label: string; region: string | null; security_flag: boolean; score: number }
interface Trace {
  run_id: string; dataset_ids: string[]; document_ids: string[]; months: string[]; quarter_split: string;
  provider: string; model_id: string; fallback: string[]; filters: Record<string, string | null>;
  intent: string; llm_intent: string; intent_source: string; brand_source: string;
  calc_ids: string[]; evidence_ids: string[]; dropped_sentences: number; validator_decision: string; reasons: string[];
}
interface AskResponse { status: "ok" | "abstain" | "clarify" | "error"; answer: Answer | null; message: string; questions: string[]; reasons: string[]; evidence: Evidence[]; trace: Trace }
interface Row { key: string; T1: number; T2: number; abs: number; pct: number | null; unitsT1: number; unitsT2: number; unitsPct: number | null; shareOfDecline: number }
interface Facts {
  totals: { T1: number; T2: number; abs: number; pct: number; unitsT1: number; unitsT2: number; unitsPct: number; pricePct: number };
  months: string[]; available_months: string[]; quarter_split: string;
  dimensions: { brands: string[]; regions: string[]; canales: string[]; presentaciones: string[] };
  byRegion: Row[]; byChannel: Row[]; byPresentation: Row[];
  monthly: Array<{ mes: string; venta: number; unidades: number }>;
  monthlyByRegion: Record<string, Array<{ mes: string; venta: number; unidades: number }>>;
  ranking: { worstRegion: string | null };
  quality: { raw_rows: number; clean_rows: number; counts: Record<string, number>; quarantined: Array<{ registro_id: string; reason: string }> };
}
interface Dataset { id: string; name: string; sha256: string; rowCount: number; minMonth: string; maxMonth: string; quarterSplit: string; builtIn: boolean; months?: string[] }
interface DocumentMeta { id: string; name: string; source: string; chunk_count: number; flagged_count: number; built_in: boolean }
interface Health { status: string; providers: Array<{ provider: string; available: boolean }>; default_provider?: string | null; login?: boolean; brands: string[]; document_brand: string | null }
interface UploadPreview { valid: boolean; name: string; rowCount: number; minMonth: string; maxMonth: string; quarterSplit: string; months: string[]; errors: string[]; warnings: string[]; conflicts: Array<{ month: string; datasetName: string }>; idConflicts: string[]; duplicateOf: string | null }

type LlmProviderChoice = "auto" | "gemini" | "nvidia" | "local";
const PROVIDER_KEY = "qa-llm-provider";
const PROVIDER_LABELS: Record<string, string> = { gemini: "Gemini", nvidia: "NVIDIA", local: "Modelo local" };

function readProviderChoice(): LlmProviderChoice {
  const value = localStorage.getItem(PROVIDER_KEY);
  return value === "gemini" || value === "nvidia" || value === "local" ? value : "auto";
}

const state = {
  datasets: [] as Dataset[],
  selectedDatasets: new Set<string>(),
  documents: [] as DocumentMeta[],
  selectedDocs: new Set<string>(),
  brands: [] as string[],
  defaultBrand: "",
  llmProvider: readProviderChoice(),
  busy: false,
  messages: 0,
  stats: { brand: "", region: "", canal: "", presentacion: "", compare: "", dim: "byRegion" as "byRegion" | "byChannel" | "byPresentation", metric: "ventas" as "ventas" | "unidades" },
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const nf0 = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("es-CO", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cop = (v: number) => `${v < 0 ? "−" : ""}$${nf0.format(Math.abs(v))}`;
const pct = (v: number | null) => (v === null ? "n/d" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${nf2.format(Math.abs(v))} %`);
const amount = (v: number, metric: string) => (metric === "unidades" ? `${nf0.format(v)} uds` : cop(v));
function compact(v: number, metric: string): string {
  const a = Math.abs(v);
  const sign = v < 0 ? "−" : "";
  if (metric === "unidades") return sign + (a >= 1000 ? `${nf1.format(a / 1000)} mil` : nf0.format(a));
  // Igual que millions() en la API.
  return `${sign}$${nf1.format(a / 1e6)} M`;
}

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = String(value);
    else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2), value as EventListener);
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children) if (child !== null && child !== undefined && child !== false) el.append(child);
  return el;
}

const SVG = "http://www.w3.org/2000/svg";
function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, text?: string): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, { credentials: "include", ...init });
  // Login activo y sesión vencida: volver al formulario.
  if (res.status === 401) {
    location.replace("/login");
    throw new Error("Sesión vencida");
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok && !("trace" in body)) throw new Error(String(body.message ?? `HTTP ${res.status}`));
  return body as T;
}
const postJson = <T>(path: string, payload: unknown) =>
  api<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });

function bindTip(el: Element, text: string) {
  el.setAttribute("tabindex", "0");
  el.setAttribute("aria-label", text);
  const tip = $("tooltip");
  const show = (x: number, y: number) => {
    tip.textContent = text;
    tip.hidden = false;
    tip.style.left = `${Math.min(x + 14, window.innerWidth - 330)}px`;
    tip.style.top = `${y + 14}px`;
  };
  el.addEventListener("mousemove", (e) => show((e as MouseEvent).clientX, (e as MouseEvent).clientY));
  el.addEventListener("mouseleave", () => (tip.hidden = true));
  el.addEventListener("focus", () => {
    const r = (el as SVGGraphicsElement).getBoundingClientRect();
    show(r.right, r.top);
  });
  el.addEventListener("blur", () => (tip.hidden = true));
}

/** Botón «i» que explica el cálculo de un indicador (ratón, teclado y lector de pantalla). */
function info(text: string): HTMLButtonElement {
  const button = h("button", { class: "info", type: "button" }, "i");
  bindTip(button, text);
  return button;
}

function cardInfo(chartId: string, text: string) {
  const title = $(chartId).closest("article")?.querySelector("h2");
  if (!title) return;
  title.querySelector(".info")?.remove();
  title.append(info(text));
}

/** Confirma en la misma fila: borrar no se puede deshacer. */
function removeButton(name: string, warning: string, action: () => Promise<void>): HTMLButtonElement {
  const button = h("button", { class: "link-btn", type: "button", "aria-label": `Quitar ${name}` }, "Quitar");
  button.addEventListener("click", () => {
    const row = button.closest(".check");
    if (!row || row.querySelector(".confirm")) return;
    const no = h("button", { class: "btn small", type: "button" }, "Cancelar");
    const yes = h("button", { class: "btn small danger", type: "button" }, "Sí, quitar");
    const box = h("div", { class: "confirm", role: "group", "aria-label": `Confirmar: quitar ${name}` },
      h("span", {}, warning), h("div", { class: "row" }, yes, no));
    no.addEventListener("click", () => { box.remove(); button.focus(); });
    yes.addEventListener("click", async () => {
      yes.disabled = no.disabled = true;
      yes.textContent = "Quitando…";
      try {
        await action();
      } catch (error) {
        box.replaceChildren(h("span", { class: "error-text" }, `No se pudo quitar: ${(error as Error).message}`), no);
        no.disabled = false;
      }
    });
    row.append(box);
    no.focus();
  });
  return button;
}

function bindRemoveAll() {
  const box = $("remove-all-confirm");
  $("remove-all").addEventListener("click", () => {
    const docs = state.documents.filter((d) => !d.built_in);
    const total = docs.length + state.datasets.length;
    const run = async () => {
      box.replaceChildren(h("p", { class: "muted" }, "Quitando…"));
      try {
        for (const d of docs) await api(`/api/documents/${encodeURIComponent(d.id)}`, { method: "DELETE" });
        for (const d of state.datasets) await api(`/api/datasets/${encodeURIComponent(d.id)}`, { method: "DELETE" });
        box.replaceChildren();
      } catch (error) {
        box.replaceChildren(h("p", { class: "error-text" }, `No se pudo quitar todo: ${(error as Error).message}`));
      }
      state.selectedDocs.clear();
      state.selectedDatasets.clear();
      await loadDocuments();
      await loadDatasets();
      void loadStats();
    };
    const cancel = h("button", { class: "btn small", type: "button", onclick: () => { box.replaceChildren(); $("remove-all").focus(); } }, "Cancelar");
    box.replaceChildren(h("div", { class: "confirm", role: "group", "aria-label": "Confirmar: quitar todos" },
      h("span", {}, `Se borran los ${total} archivos (ventas y documentos). No se puede deshacer.`),
      h("div", { class: "row" },
        h("button", { class: "btn small danger", type: "button", onclick: () => void run() }, "Sí, quitar todo"),
        cancel)));
    cancel.focus();
  });
}

async function loadDatasets() {
  const { datasets } = await api<{ datasets: Dataset[] }>("/api/datasets");
  state.datasets = datasets;
  for (const id of [...state.selectedDatasets]) if (!datasets.some((d) => d.id === id)) state.selectedDatasets.delete(id);
  if (state.selectedDatasets.size === 0 && datasets[0]) state.selectedDatasets.add(datasets[0].id);
  renderDatasets();
}

function renderDatasets() {
  renderFiles();
}

async function removeDataset(id: string) {
  await api(`/api/datasets/${encodeURIComponent(id)}`, { method: "DELETE" });
  state.selectedDatasets.delete(id);
  await loadDatasets();
  await loadStats();
}

type CsvItem = {
  file: File;
  csv: string;
  name: string;
  split?: string;
  preview: UploadPreview | null;
  status: "revisando" | "lista" | "error" | "guardando";
  message: string;
  /** Otro archivo de esta misma carga con meses repetidos. */
  clash: string;
};
let csvItems: CsvItem[] = [];
const monthLabel = (m: string) => describePeriod([m]).name;
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function addCsvFiles(files: File[]) {
  for (const file of files) {
    if (csvItems.some((item) => item.file.name === file.name)) continue;
    csvItems.push({ file, csv: "", name: file.name.replace(/\.csv$/i, "").replace(/[_-]+/g, " "), preview: null, status: "revisando", message: "", clash: "" });
  }
  renderUpload();
  void Promise.all(csvItems.filter((item) => item.status === "revisando").map(validateCsv));
}

/** La API valida cada archivo contra lo guardado; aquí se comparan entre sí los de esta carga. */
function markClashes() {
  const taken = new Map<string, string>();
  for (const item of csvItems) {
    item.clash = "";
    if (item.status !== "lista" || !item.preview) continue;
    const other = item.preview.months.map((m) => taken.get(m)).find(Boolean);
    if (other) {
      item.clash = other;
      continue;
    }
    for (const m of item.preview.months) taken.set(m, item.file.name);
  }
}
const isReady = (item: CsvItem) => item.status === "lista" && !item.clash;

async function validateCsv(item: CsvItem) {
  item.status = "revisando";
  try {
    item.csv ||= await item.file.text();
    const preview = await postJson<UploadPreview>("/api/datasets/validate", { csv: item.csv, name: item.name || item.file.name, quarter_split: item.split });
    if (!csvItems.includes(item)) return;
    item.preview = preview;
    item.split = preview.quarterSplit;
    item.status = preview.valid && !preview.duplicateOf ? "lista" : "error";
    item.message = "";
  } catch (error) {
    item.preview = null;
    item.status = "error";
    item.message = (error as Error).message;
  }
  markClashes();
  renderUpload();
}

function csvBlock(item: CsvItem, busy: boolean): HTMLElement {
  const remove = h("button", { class: "link-btn", type: "button", disabled: busy, "aria-label": `Sacar ${item.file.name}` }, "Sacar");
  remove.addEventListener("click", () => { csvItems = csvItems.filter((other) => other !== item); markClashes(); renderUpload(); });
  const block = h("div", { class: `csv-item ${isReady(item) ? "lista" : item.status === "lista" ? "error" : item.status}` },
    h("div", { class: "upload-file" }, h("span", { class: "name" }, item.file.name, h("span", { class: "muted" }, ` · ${fileSize(item.file.size)}`)), remove));
  if (item.status === "revisando" || item.status === "guardando") {
    block.append(h("p", { class: "muted" }, item.status === "revisando" ? "Revisando el archivo…" : "Guardando…"));
    return block;
  }
  const p = item.preview;
  if (!p) {
    block.append(h("p", { class: "error-text" }, `✕ ${item.message}`));
    return block;
  }
  const problems = [
    ...p.errors,
    ...p.conflicts.map((c) => `${capitalize(monthLabel(c.month))} ya está en «${c.datasetName}».`),
    ...(p.idConflicts.length ? [`${nf0.format(p.idConflicts.length)} registro_id ya existen en otro archivo.`] : []),
    ...(p.duplicateOf ? [`Es el mismo archivo que «${p.duplicateOf}».`] : []),
    ...(item.message ? [item.message] : []),
    ...(item.clash ? [`Tiene los mismos meses que «${item.clash}», que también estás cargando. Saca uno de los dos.`] : []),
  ];
  block.append(
    isReady(item)
      ? h("p", { class: "ok-text" }, `✓ ${nf0.format(p.rowCount)} filas válidas, ${describePeriod(p.months).name}.`)
      : h("p", { class: "error-text" }, "✕ No se puede cargar:"),
    problems.length ? h("ul", { class: "issues error-text" }, ...problems.map((t) => h("li", {}, t))) : "",
    p.warnings.length ? h("ul", { class: "issues warn-text" }, ...p.warnings.map((t) => h("li", {}, `Aviso: ${t}`))) : "",
  );
  if (isReady(item)) {
    const name = h("input", { type: "text", maxlength: 80, value: item.name, "aria-label": `Nombre para reconocer ${item.file.name}` });
    name.addEventListener("input", () => (item.name = name.value));
    const option = (m: string) => {
      const a = describePeriod(p.months.filter((x) => x <= m));
      const b = describePeriod(p.months.filter((x) => x > m));
      const uneven = p.months.filter((x) => x <= m).length !== p.months.filter((x) => x > m).length;
      return capitalize(`${a.name} frente a ${b.name}${uneven ? " (distinto largo)" : ""}`);
    };
    const compare = h("select", { "aria-label": `Qué comparar en ${item.file.name}` },
      ...p.months.slice(0, -1).map((m) => h("option", { value: m, selected: m === p.quarterSplit }, option(m))));
    compare.addEventListener("change", () => { item.split = compare.value; void validateCsv(item); });
    block.append(
      h("label", { class: "field" }, h("span", {}, "Nombre para reconocerlo"), name),
      h("label", { class: "field" }, h("span", {}, "¿Qué quieres comparar?"), compare),
    );
  }
  return block;
}

/** Guarda los válidos de a uno; tras cada uno se revisan los demás (pueden repetir meses). */
async function saveCsvItems() {
  for (const item of [...csvItems]) {
    if (!isReady(item) || !csvItems.includes(item)) continue;
    const name = item.name.trim() || item.file.name;
    item.status = "guardando";
    renderUpload();
    try {
      const result = await postJson<{ dataset: Dataset | null }>("/api/datasets", { csv: item.csv, name, quarter_split: item.split });
      if (result.dataset) state.selectedDatasets.add(result.dataset.id);
      csvItems = csvItems.filter((other) => other !== item);
      chatNote(`✓ Datos de ventas «${name}» guardados y en uso.`);
      await loadDatasets();
      await Promise.all(csvItems.map(validateCsv));
    } catch (error) {
      Object.assign(item, { status: "error", message: `No se pudo guardar: ${(error as Error).message}` });
    }
  }
  renderUpload();
  await loadStats();
}

const SOURCE_LABELS: Record<string, string> = {
  reporte: "Reporte comercial", consumidor: "Investigación de consumidor", canales: "Observaciones de canales", otro: "Otro o contexto",
};

async function loadDocuments() {
  const { documents } = await api<{ documents: DocumentMeta[] }>("/api/documents");
  const known = new Set(state.documents.map((d) => d.id));
  state.documents = documents;
  for (const d of documents) if (!known.has(d.id)) state.selectedDocs.add(d.id);
  for (const id of [...state.selectedDocs]) if (!documents.some((d) => d.id === id)) state.selectedDocs.delete(id);
  renderDocuments();
}

function renderDocuments() {
  renderFiles();
}

const TYPE_TAG: Record<string, string> = { reporte: "Reporte", consumidor: "Consumidor", canales: "Canales", otro: "Contexto" };

/** Ventas y documentos en una sola lista: la casilla decide si se usa al responder. */
function renderFiles() {
  renderStartStatus();
  const total = state.datasets.length + state.documents.length;
  const used = state.datasets.filter((d) => state.selectedDatasets.has(d.id)).length + state.documents.filter((d) => state.selectedDocs.has(d.id)).length;
  $("files-count").textContent = total ? `${used} de ${total} en uso` : "";
  $("remove-all").hidden = total === 0;
  if (total === 0) {
    $("file-list").replaceChildren(h("p", { class: "check-meta" }, "Aún no hay archivos. Agrégalos desde la conversación."));
    return;
  }
  const row = (id: string, checked: boolean, name: string, tag: string, tagClass: string, meta: Child[], onToggle: (box: HTMLInputElement) => void, remove: HTMLElement | null) => {
    const box = h("input", { type: "checkbox", id, checked });
    box.addEventListener("change", () => onToggle(box));
    return h("div", { class: "check" }, box,
      h("div", {},
        h("label", { class: "check-name", for: id }, name),
        h("div", { class: "check-meta" }, h("span", { class: `type-tag ${tagClass}` }, tag), " ", ...meta)),
      remove);
  };
  $("file-list").replaceChildren(
    ...state.datasets.map((d) => row(`ds-${d.id}`, state.selectedDatasets.has(d.id), d.name, "Ventas", "ventas",
      [`${describePeriod(d.months?.length ? d.months : [d.minMonth, d.maxMonth]).name} · ${nf0.format(d.rowCount)} filas`],
      (box) => {
        // Sin ningún archivo de ventas marcado no hay nada que analizar.
        if (!box.checked && state.selectedDatasets.size === 1) {
          box.checked = true;
          $("dataset-note").textContent = "Debe quedar al menos un archivo de ventas en uso.";
          return;
        }
        $("dataset-note").textContent = "";
        if (box.checked) state.selectedDatasets.add(d.id);
        else state.selectedDatasets.delete(d.id);
        renderFiles();
        void loadStats();
      },
      removeButton(d.name, "Se borra de la base de datos y no se puede deshacer.", () => removeDataset(d.id)))),
    ...state.documents.map((d) => {
      let blocked: HTMLElement | null = null;
      if (d.flagged_count) {
        blocked = h("span", { class: "blocked" }, `${d.flagged_count} ${d.flagged_count > 1 ? "bloqueadas" : "bloqueada"}`);
        bindTip(blocked, "Partes con instrucciones dirigidas a la IA. Por seguridad no se usan al responder.");
      }
      return row(`doc-${d.id}`, state.selectedDocs.has(d.id), d.name, TYPE_TAG[d.source] ?? d.source, "doc",
        [`${d.chunk_count} partes leídas`, blocked ? " · " : null, blocked],
        (box) => {
          if (box.checked) state.selectedDocs.add(d.id);
          else state.selectedDocs.delete(d.id);
          renderFiles();
        },
        d.built_in ? null : removeButton(d.name, "Se borra el documento y sus partes leídas. No se puede deshacer.", () => removeDocument(d.id)));
    }),
  );
}

function guessSource(name: string): string {
  const n = name.toLowerCase();
  if (/reporte|informe|comercial/.test(n)) return "reporte";
  if (/consumidor|investigaci|entrevista|encuesta/.test(n)) return "consumidor";
  if (/observaci|canal|campo|visita/.test(n)) return "canales";
  return "otro";
}

type QueueItem = { file: File; source: string; status: "pendiente" | "procesando" | "error"; detail: string; retry: boolean };
let queue: QueueItem[] = [];
let uploadCard: HTMLElement | null = null;
const MAX_DOC_BYTES = 10 * 1024 * 1024;
const fileSize = (bytes: number) => (bytes >= 1e6 ? `${nf1.format(bytes / 1e6)} MB` : `${nf0.format(Math.max(1, Math.round(bytes / 1e3)))} KB`);
const SOURCE_HELP =
  "Reporte comercial: sus cifras se contrastan con las ventas.\nInvestigación de consumidor: encuestas o entrevistas; ayudan a explicar.\nObservaciones de canales: visitas a tiendas o al campo; ayudan a explicar.\nOtro o contexto: información general; no se contrasta.";

/** Una sola tarjeta en la conversación reúne todo lo que falta revisar antes de cargar. */
function renderUpload() {
  if (queue.length === 0 && csvItems.length === 0) {
    uploadCard?.remove();
    uploadCard = null;
    return;
  }
  if (!uploadCard?.isConnected) {
    uploadCard = h("article", { class: "upload-card", "aria-label": "Agregar archivos" });
    $("thread").append(uploadCard);
  }
  const sections: HTMLElement[] = [];
  const csvBusy = csvItems.some((item) => item.status === "revisando" || item.status === "guardando");
  if (csvItems.length > 0) {
    sections.push(h("section", { class: "upload-section" },
      h("h3", {}, csvItems.length === 1 ? "Datos de ventas" : `Datos de ventas (${csvItems.length} archivos)`),
      ...csvItems.map((item) => csvBlock(item, csvBusy))));
  }
  if (queue.length > 0) {
    const busy = queue.some((item) => item.status === "procesando");
    sections.push(h("section", { class: "upload-section" },
      h("h3", {}, "Documentos", h("span", { class: "label" }, "Tipo de fuente", info(SOURCE_HELP))),
      h("ul", { class: "upload-list" }, ...queue.map((item, index) => {
        const row = h("li", { class: `upload-row ${item.status}` },
          h("span", { class: "upload-name" }, item.file.name, h("span", { class: "muted" }, ` · ${fileSize(item.file.size)}`)));
        const remove = h("button", { class: "link-btn", type: "button", disabled: busy, "aria-label": `Sacar ${item.file.name}` }, "Sacar");
        remove.addEventListener("click", () => { queue.splice(index, 1); renderUpload(); });
        if (item.status === "pendiente") {
          const select = h("select", { "aria-label": `Tipo de fuente de ${item.file.name}` },
            ...Object.entries(SOURCE_LABELS).map(([value, label]) => h("option", { value, selected: value === item.source }, label)));
          select.addEventListener("change", () => (item.source = select.value));
          row.append(select, remove);
          if (item.detail) row.append(h("span", { class: "upload-status warn-text" }, item.detail));
        } else if (item.status === "procesando") {
          row.append(h("span", { class: "upload-status muted" }, "Procesando…"));
        } else {
          const retry = item.retry
            ? h("button", { class: "link-btn", type: "button", onclick: () => { Object.assign(item, { status: "pendiente", detail: "", retry: false }); renderUpload(); } }, "Reintentar")
            : null;
          row.append(h("span", { class: "upload-status error-text" }, `✕ ${item.detail}`), h("span", { class: "row" }, retry, remove));
        }
        return row;
      })),
    ));
  }
  const busy = csvBusy || queue.some((item) => item.status === "procesando");
  const pendingDocs = queue.filter((item) => item.status === "pendiente").length;
  const readyCsv = csvItems.filter(isReady).length;
  const parts = [
    readyCsv ? (readyCsv === 1 ? "ventas" : `${readyCsv} archivos de ventas`) : "",
    pendingDocs ? (pendingDocs === 1 ? "1 documento" : `${pendingDocs} documentos`) : "",
  ].filter(Boolean);
  sections.push(h("button", { class: "btn primary block", type: "button", disabled: busy || parts.length === 0, onclick: () => void uploadAll() },
    busy ? "Cargando…" : parts.length ? `Cargar ${parts.join(" y ")}` : "Revisa los avisos para continuar"));
  uploadCard.replaceChildren(
    h("header", { class: "upload-head" },
      h("strong", {}, "Revisa antes de cargar"),
      h("button", { class: "link-btn", type: "button", onclick: () => { queue = []; csvItems = []; renderUpload(); } }, "Cancelar todo")),
    ...sections,
  );
  uploadCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function uploadAll() {
  if (csvItems.some(isReady)) await saveCsvItems();
  if (queue.some((item) => item.status === "pendiente")) await uploadDocuments();
}

function addToQueue(files: FileList | File[]) {
  const rejected: string[] = [];
  for (const file of [...files]) {
    if (!DOC_EXT.test(file.name)) { rejected.push(`${file.name}: formato no soportado (usa PDF, Word .docx, Markdown o texto)`); continue; }
    if (file.size > MAX_DOC_BYTES) { rejected.push(`${file.name}: pesa ${fileSize(file.size)}; el máximo es 10 MB`); continue; }
    if (queue.some((item) => item.file.name === file.name)) continue;
    const base = file.name.replace(/\.[^.]+$/, "").replace(/^\d+_/, "").replace(/_/g, " ").toLowerCase();
    const loaded = state.documents.some((d) => d.name.toLowerCase() === base);
    queue.push({ file, source: guessSource(file.name), status: "pendiente", detail: loaded ? "Ya hay un documento con este nombre." : "", retry: false });
  }
  for (const text of rejected) chatNote(`✕ ${text}`, "error");
  renderUpload();
}

/** Los cargados salen de la tarjeta y quedan resumidos en el chat; los que fallan se quedan. */
async function uploadDocuments() {
  const loaded: string[] = [];
  for (const item of queue.filter((entry) => entry.status === "pendiente")) {
    Object.assign(item, { status: "procesando", detail: "" });
    renderUpload();
    const form = new FormData();
    form.set("file", item.file);
    form.set("source", item.source);
    try {
      const res = await fetch(`${API}/api/documents`, { method: "POST", body: form, credentials: "include" });
      const body = (await res.json()) as { document?: DocumentMeta; flagged?: Array<{ id: string }>; message?: string };
      if (!res.ok || !body.document) {
        // 400 = el archivo no sirve (repetido, vacío, dañado): reintentar no cambia nada.
        Object.assign(item, { status: "error", detail: body.message ?? `Error ${res.status}`, retry: res.status >= 500 });
        continue;
      }
      const flagged = body.flagged?.length ?? 0;
      loaded.push(`${body.document.name} (${SOURCE_LABELS[item.source]}, ${body.document.chunk_count} partes${flagged ? `, ${flagged} bloqueada${flagged > 1 ? "s" : ""}` : ""})`);
      queue = queue.filter((entry) => entry !== item);
    } catch (error) {
      Object.assign(item, { status: "error", detail: `No se pudo enviar: ${(error as Error).message}`, retry: true });
    }
  }
  if (loaded.length > 0) chatNote(`✓ ${loaded.length === 1 ? "Documento cargado y en uso" : `${loaded.length} documentos cargados y en uso`}: ${loaded.join("; ")}.`);
  renderUpload();
  await loadDocuments();
}

async function removeDocument(id: string) {
  await api(`/api/documents/${encodeURIComponent(id)}`, { method: "DELETE" });
  state.selectedDocs.delete(id);
  await loadDocuments();
}

const DOC_EXT = /\.(pdf|docx|md|markdown|txt)$/i;
const isCsv = (file: File) => /\.csv$/i.test(file.name) || file.type === "text/csv";

/** Cada archivo va a su flujo según su tipo, sin importar dónde se soltó. */
function routeFiles(list: FileList | File[]) {
  const files = [...list];
  const csv = files.filter(isCsv);
  const docs = files.filter((file) => !isCsv(file) && DOC_EXT.test(file.name));
  const unsupported = files.filter((file) => !isCsv(file) && !DOC_EXT.test(file.name));
  showView("chat");
  if (csv.length > 0) addCsvFiles(csv);
  if (docs.length > 0) addToQueue(docs);
  if (unsupported.length > 0) {
    chatNote(`✕ ${unsupported.map((file) => file.name).join(", ")}: formato no soportado. Usa CSV para ventas y PDF, Word o Markdown para documentos.`, "error");
  }
}

function chatNote(text: string, kind: "info" | "error" = "info") {
  // «note-…»: la clase «info» ya es el botón «i» de los tooltips.
  $("thread").append(h("p", { class: `msg-note note-${kind}`, role: kind === "error" ? "alert" : "status" }, text));
  scrollToBottom();
}

/** Resumen bajo el recuadro de inicio: qué ventas y documentos están en uso. */
function renderStartStatus() {
  const datasets = state.datasets.filter((d) => state.selectedDatasets.has(d.id));
  $("welcome-csv-status").textContent = datasets.length
    ? `✓ Ventas: ${datasets.map((d) => `${d.name} (${describePeriod(d.months?.length ? d.months : [d.minMonth, d.maxMonth]).name})`).join(", ")}`
    : "Ventas: todavía no hay un CSV en uso";
  const docs = state.documents.filter((d) => state.selectedDocs.has(d.id)).length;
  $("welcome-docs-status").textContent = docs ? `✓ Documentos: ${docs === 1 ? "1 en uso" : `${docs} en uso`}` : "Documentos: ninguno todavía (opcional)";
}

function bindChatDrop() {
  const view = $("view-chat");
  const overlay = $("drop-overlay");
  const targets = [...overlay.querySelectorAll<HTMLElement>(".drop-target")];
  let depth = 0;
  const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
  const close = () => {
    depth = 0;
    overlay.hidden = true;
    for (const target of targets) target.classList.remove("over");
  };
  view.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    depth += 1;
    overlay.hidden = false;
  });
  view.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) close();
  });
  view.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  view.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    close();
    if (e.dataTransfer?.files.length) routeFiles(e.dataTransfer.files);
  });
  for (const target of targets) {
    target.addEventListener("dragenter", () => target.classList.add("over"));
    target.addEventListener("dragleave", () => target.classList.remove("over"));
  }
  window.addEventListener("dragend", close);
  for (const id of ["welcome-file", "attach-file"]) {
    const input = $<HTMLInputElement>(id);
    input.addEventListener("change", () => {
      if (input.files?.length) routeFiles(input.files);
      input.value = "";
    });
  }
}

const INTENT_LABEL: Record<string, string> = {
  quantitative: "Cálculo", integrated: "Explicación", contrast: "Contraste", reliability: "Causalidad", insufficient: "Fuera de alcance", help: "Ayuda",
};

/** Preguntas de seguimiento construidas con lo que respondió el sistema, no frases fijas. */
function followUps(r: AskResponse): string[] {
  const brand = r.trace?.filters?.brand ?? "";
  const subject = brand ? ` de ${brand}` : "";
  const region = r.trace?.filters?.region
    ?? r.answer?.key_figures?.find((f) => f.calc_id === "region_pct")?.label.split(":")[0]
    ?? r.answer?.claims.find((c) => c.kind === "region_mas_afectada")?.observed.match(/mayor caída es de (\p{Lu}\p{L}+)/u)?.[1];
  const where = region ? ` en ${region}` : "";
  switch (r.trace?.intent) {
    case "quantitative":
      return [`¿Qué explica la caída${subject}${where}?`, `¿Cómo cambiaron las unidades${subject} por canal?`, "¿Los documentos coinciden con estas cifras?"];
    case "integrated":
      return [`¿Podemos afirmar que los faltantes causaron la caída${where}?`, "¿Los documentos coinciden con las ventas?", `¿Cómo varió el precio promedio por unidad${subject}?`];
    case "contrast":
      return [`¿Cuál fue la variación real por región${subject}?`, `¿Qué explica la caída${subject}${where}?`];
    case "reliability":
      return [`¿Qué otros factores podrían explicar la caída${subject}?`, "¿Qué dato haría falta para comprobarlo?"];
    default:
      return [];
  }
}

function autoGrow() {
  const ta = $<HTMLTextAreaElement>("query");
  ta.style.height = "auto";
  ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
}

interface Turn { q: string; r: AskResponse | null; error?: string; seconds: number }
interface Conversation { id: string; title: string; updatedAt: number; turns: Turn[] }

const STORE_KEY = "qa-conversations";
const MAX_CONVERSATIONS = 20;
let conversations: Conversation[] = [];
let currentId: string | null = null;

function loadConversations() {
  try { conversations = JSON.parse(localStorage.getItem(STORE_KEY) ?? "[]") as Conversation[]; } catch { conversations = []; }
  localStorage.removeItem("qa-history"); // formato anterior: solo preguntas sueltas
}

function saveConversations() {
  conversations = conversations.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_CONVERSATIONS);
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(conversations));
  } catch {
    // Sin espacio: se descartan las conversaciones más antiguas hasta que quepa.
    while (conversations.length > 1) {
      conversations.pop();
      try { localStorage.setItem(STORE_KEY, JSON.stringify(conversations)); break; } catch {}
    }
  }
}

function addTurn(turn: Turn) {
  let conv = conversations.find((c) => c.id === currentId);
  if (!conv) {
    conv = { id: crypto.randomUUID(), title: turn.q, updatedAt: Date.now(), turns: [] };
    conversations.unshift(conv);
    currentId = conv.id;
  }
  conv.turns.push(turn);
  conv.updatedAt = Date.now();
  saveConversations();
  renderHistory();
}

function whenLabel(ts: number): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(new Date()) - day(new Date(ts))) / 86_400_000);
  if (diff === 0) return new Date(ts).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" });
  if (diff === 1) return "Ayer";
  return new Date(ts).toLocaleDateString("es-CO", { day: "numeric", month: "short" });
}

function renderHistory() {
  const list = $("history");
  $("clear-history").hidden = conversations.length === 0;
  if (conversations.length === 0) {
    list.replaceChildren(h("li", { class: "muted empty-history" }, "Tus conversaciones aparecerán aquí."));
    return;
  }
  list.replaceChildren(...conversations.map((conv) => {
    const active = conv.id === currentId;
    const n = conv.turns.length;
    return h("li", { class: `conv${active ? " active" : ""}` },
      h("button", { class: "conv-open", type: "button", title: conv.title, "aria-current": active ? "true" : undefined, onclick: () => openConversation(conv.id) },
        h("span", { class: "conv-title" }, conv.title),
        h("span", { class: "conv-meta" }, `${whenLabel(conv.updatedAt)}, ${n} pregunta${n === 1 ? "" : "s"}`)),
      h("button", { class: "conv-delete", type: "button", "aria-label": `Borrar la conversación «${conv.title}»`, title: "Borrar", onclick: () => deleteConversation(conv.id) }, "×"));
  }));
}

/** Primera marca encontrada al recorrer hacia atrás los turnos de la conversación abierta. */
function previousBrand(): string | null {
  const conv = conversations.find((c) => c.id === currentId);
  const turns = conv?.turns ?? [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const brand = turns[i]?.r?.trace?.filters?.brand;
    if (brand) return brand;
  }
  return null;
}

function resetThread() {
  const welcome = $("welcome");
  // Una carga pendiente (con el panel del CSV adentro) se conserva al cambiar de conversación.
  $("thread").replaceChildren(welcome, ...(uploadCard ? [uploadCard] : []));
  welcome.hidden = false;
}

function openConversation(id: string) {
  const conv = conversations.find((c) => c.id === id);
  if (!conv || state.busy) return;
  currentId = id;
  showView("chat");
  resetThread();
  $("welcome").hidden = true;
  for (const turn of conv.turns) {
    $("thread").append(h("div", { class: "msg-user" }, turn.q),
      turn.r ? renderBotMessage(turn.r, turn.seconds) : h("div", { class: "msg-bot" }, h("p", { class: "error-text" }, turn.error ?? "Sin respuesta guardada.")));
  }
  renderHistory();
  scrollToBottom();
}

function deleteConversation(id: string) {
  conversations = conversations.filter((c) => c.id !== id);
  saveConversations();
  if (currentId === id) { currentId = null; resetThread(); }
  renderHistory();
}

function newConversation() {
  currentId = null;
  resetThread();
  showView("chat");
  renderHistory();
  $<HTMLTextAreaElement>("query").focus();
}

function scrollToBottom() {
  requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }));
}

async function ask(query: string) {
  const q = query.trim();
  if (q.length < 3 || state.busy) return;
  showView("chat");
  $("welcome").hidden = true;
  state.busy = true;
  const send = $<HTMLButtonElement>("ask-button");
  send.disabled = true;
  $<HTMLTextAreaElement>("query").value = "";
  autoGrow();

  const thread = $("thread");
  thread.append(h("div", { class: "msg-user" }, q));
  const counter = h("span", {}, "Leyendo la pregunta…");
  const pending = h("div", { class: "msg-bot" }, h("div", { class: "thinking" }, h("span", { class: "dots", "aria-hidden": "true" }, h("i"), h("i"), h("i")), counter));
  thread.append(pending);
  scrollToBottom();
  const start = performance.now();
  const timer = window.setInterval(() => {
    const secs = Math.round((performance.now() - start) / 1000);
    counter.textContent = secs < 3 ? "Calculando cifras y buscando evidencia…" : `Redactando y verificando la respuesta… ${secs} s`;
  }, 500);

  try {
    const result = await postJson<AskResponse>("/api/ask", {
      query: q,
      dataset_ids: [...state.selectedDatasets],
      document_ids: [...state.selectedDocs],
      llm_provider: state.llmProvider,
      context: { brand: previousBrand() },
    });
    const seconds = (performance.now() - start) / 1000;
    pending.replaceWith(renderBotMessage(result, seconds));
    addTurn({ q, r: result, seconds });
  } catch (error) {
    const message = `No pude consultar la API: ${(error as Error).message}. Revisa que esté corriendo en ${API}.`;
    pending.replaceWith(h("div", { class: "msg-bot" }, h("p", { class: "error-text" }, message)));
    addTurn({ q, r: null, error: message, seconds: 0 });
  } finally {
    window.clearInterval(timer);
    state.busy = false;
    send.disabled = false;
    $<HTMLTextAreaElement>("query").focus();
    scrollToBottom();
  }
}

function flash(target: Element | null) {
  if (!target) return;
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.add("flash");
  window.setTimeout(() => target.classList.remove("flash"), 1400);
}

interface Gloss { re: RegExp; text: string }
const GLOSARIO: Gloss[] = [
  { re: /ventas netas/i, text: "Ventas en pesos después de descuentos y devoluciones." },
  { re: /−?\$[\d.]+,\d M\b/, text: "M = millones de pesos, redondeado a un decimal. El monto exacto está en «Ver detalle»." },
  { re: /trimestre|trim\./i, text: "Trimestre: bloque de 3 meses. 1.er = enero a marzo; 2.º = abril a junio; 3.er = julio a septiembre; 4.º = octubre a diciembre." },
  { re: /semestre|sem\./i, text: "Semestre: bloque de 6 meses. 1.er = enero a junio; 2.º = julio a diciembre." },
  { re: /variaci[oó]n/i, text: "Cuánto cambió en proporción: (valor del segundo período ÷ valor del primero − 1) × 100. Si es negativa, bajó." },
  { re: /precio promedio por unidad/i, text: "Ventas netas ÷ unidades vendidas. No es un precio de lista: también cambia si cambia la mezcla de presentaciones o canales." },
  { re: /mezcla de productos/i, text: "Qué parte de las ventas viene de cada presentación o canal. Si se venden más formatos caros, el precio promedio sube aunque ningún precio cambie." },
  { re: /hip[oó]tesis/i, text: "Explicación posible que los datos disponibles no demuestran." },
  { re: /asociaci[oó]n/i, text: "Dos cosas ocurren a la vez. Eso no prueba que una cause la otra." },
  { re: /grupo de (comparaci[oó]n|control)/i, text: "Un grupo parecido que no tuvo el factor (por ejemplo, tiendas sin la promoción). Sin él no se puede separar el efecto del factor de todo lo demás." },
  { re: /l[ií]nea base/i, text: "Cómo estaban las cosas antes del cambio; sirve de punto de comparación." },
];

let termSeq = 0;
/** El texto sr-only da la definición a lectores de pantalla. */
function term(word: string, text: string): HTMLElement {
  const id = `term-${++termSeq}`;
  const el = h("span", { class: "term", "aria-describedby": id }, word);
  bindTip(el, text);
  el.removeAttribute("aria-label");
  return h("span", {}, el, h("span", { id, class: "sr-only" }, text));
}

/** Solo la primera aparición de cada término en la tarjeta. */
function glossify(text: string, seen: Set<Gloss>): Node[] {
  const out: Node[] = [];
  let rest = text;
  for (;;) {
    let best: { index: number; word: string; gloss: Gloss } | null = null;
    for (const gloss of GLOSARIO) {
      if (seen.has(gloss)) continue;
      const m = gloss.re.exec(rest);
      if (m && (!best || m.index < best.index)) best = { index: m.index, word: m[0], gloss };
    }
    if (!best) break;
    out.push(document.createTextNode(rest.slice(0, best.index)), term(best.word, best.gloss.text));
    seen.add(best.gloss);
    rest = rest.slice(best.index + best.word.length);
  }
  out.push(document.createTextNode(rest));
  return out;
}

const sourceName = (label: string) => label.replace(/\s*\([^)]*\)\s*$/, "");

/** Los IDs internos ([F2], [REP-03]) no se muestran: pasan a botones. */
function richText(text: string, seen: Set<Gloss>, ctx: CardCtx): Node[] {
  const nodes: Node[] = [];
  let last = 0;
  for (const match of text.matchAll(/\[([^\]]+)\]/g)) {
    const ids = match[1]!.split(/\s*,\s*/);
    const findings = ids.every((id) => /^F\d+$/.test(id));
    const sources = ids.every((id) => ctx.evidence.has(id));
    if (!findings && !sources) continue;
    nodes.push(...glossify(text.slice(last, match.index), seen));
    if (findings) {
      nodes.push(h("button", {
        class: "ref", type: "button", "aria-label": ids.length > 1 ? "Ver los cálculos que respaldan esta frase" : "Ver el cálculo que respalda esta frase",
        onclick: () => ctx.goFinding(ids),
      }, ids.length > 1 ? "ver datos" : "ver dato"));
    } else {
      for (const name of [...new Set(ids.map((id) => sourceName(ctx.evidence.get(id)!)))]) {
        const first = ids.find((id) => sourceName(ctx.evidence.get(id)!) === name)!;
        nodes.push(h("button", { class: "ref", type: "button", "aria-label": `Ver la fuente: ${name}`, onclick: () => ctx.goEvidence(first) }, name));
      }
    }
    last = (match.index ?? 0) + match[0].length;
  }
  nodes.push(...glossify(text.slice(last), seen));
  return nodes;
}

function idChips(ids: string[], ctx: CardCtx): HTMLElement | null {
  if (ids.length === 0) return null;
  return h("div", { class: "chips" }, ...ids.map((id) =>
    h("button", { class: "ref", type: "button", "aria-label": `Ver fuente ${id}`, onclick: () => ctx.goEvidence(id) }, id)));
}

const VERDICT_LABEL: Record<Verdict, [string, string]> = {
  soportada: ["✓", "Coincide"], refutada: ["✕", "Los datos lo contradicen"], no_verificable: ["?", "No se puede comprobar"],
};
function verdictBadge(v: Verdict): HTMLElement {
  const [icon, label] = VERDICT_LABEL[v];
  return h("span", { class: `verdict ${v}` }, h("span", { class: "icon", "aria-hidden": "true" }, icon), label);
}

const READING_LABEL: Record<string, string> = {
  convergente: "Lo dicen al menos dos tipos de fuente",
  parcial: "Varias fuentes, pero no juntas en la región más afectada",
  solo_una_fuente: "Una sola fuente",
};

const CERTAINTY_ICON: Record<Certainty["level"], string> = { medido: "✓", contrastado: "⚖", hipotesis: "?", fuera_de_alcance: "–" };
const DIRECTION: Record<string, [string, string]> = { baja: ["▼", "Baja"], sube: ["▲", "Sube"], "sin cambio": ["=", "Sin cambio"] };

interface CardCtx {
  evidence: Map<string, string>;
  goFinding: (ids: string[]) => void;
  goEvidence: (id: string) => void;
}

function howButton(fig: KeyFigure, ctx: CardCtx, withCompare: boolean): HTMLButtonElement {
  const text = `${withCompare ? `${fig.label}: ${fig.compare}\n\n` : ""}${fig.how}`;
  const button = h("button", { class: "how", type: "button", onclick: () => ctx.goFinding([fig.finding_id]) }, "¿Cómo se calcula?");
  bindTip(button, text);
  button.setAttribute("aria-label", `Cómo se calcula. ${text.replace(/\n+/g, " ")}. Pulsa para ver el cálculo en el detalle.`);
  return button;
}

function figureCard(fig: KeyFigure, seen: Set<Gloss>, ctx: CardCtx): HTMLElement {
  const dir = fig.direction ? DIRECTION[fig.direction] : null;
  return h("article", { class: "figure", role: "listitem" },
    h("span", { class: "label" }, ...glossify(fig.label, seen)),
    h("span", { class: "value-row" },
      h("span", { class: "value" }, fig.value),
      dir ? h("span", { class: `dir ${fig.direction?.replace(" ", "-")}` }, h("span", { "aria-hidden": "true" }, dir[0]), ` ${dir[1]}`) : null),
    h("span", { class: "compare" }, ...glossify(fig.compare, seen)),
    howButton(fig, ctx, false));
}

const DECISION_LABEL: Record<string, string> = { approved: "Aprobada", abstain: "Bloqueada", clarify: "Pide aclaración", error: "Error" };

function renderBotMessage(r: AskResponse, seconds: number): HTMLElement {
  const scope = `m${++state.messages}`;
  const card = h("article", { class: "msg-bot", "aria-label": "Respuesta" });
  const a = r.answer;
  const intent = r.trace?.intent || a?.answer_type || "";
  const seen = new Set<Gloss>();
  const sections = new Map<string, HTMLDetailsElement>();
  let more: HTMLDetailsElement | null = null;
  const openSection = (name: string) => {
    if (more) more.open = true;
    const d = sections.get(name);
    if (d) d.open = true;
  };
  const ctx: CardCtx = {
    evidence: new Map(r.evidence.map((e) => [e.id, e.source_label])),
    goFinding: (ids) => {
      openSection("findings");
      for (const id of ids.slice(1)) flash(document.getElementById(`${scope}-${id}`));
      flash(document.getElementById(`${scope}-${ids[0]}`));
    },
    goEvidence: (id) => { openSection("evidence"); flash(document.getElementById(`${scope}-ev-${id}`)); },
  };

  const stateTag =
    r.status === "ok" ? h("span", { class: "tag state-ok" }, "✓ Verificada")
      : r.status === "clarify" ? h("span", { class: "tag state-warn" }, "Necesito una aclaración")
        : r.status === "abstain" ? h("span", { class: "tag state-bad" }, "Bloqueada por el verificador")
          : h("span", { class: "tag state-bad" }, "Error");
  if (r.status === "ok") {
    bindTip(stateTag, "Las cifras las calculó el sistema con los datos. Cada frase de la IA se comprobó contra esas cifras y las fuentes; las que no se pudieron respaldar se descartaron.");
    stateTag.setAttribute("aria-label", `Verificada. ${stateTag.getAttribute("aria-label")}`);
  }
  // Sin proveedor concreto (p. ej. la ayuda, que no usa IA) no se muestra modelo.
  const provider = PROVIDER_LABELS[r.trace?.provider ?? ""] ?? "";
  card.append(h("div", { class: "answer-meta" },
    intent ? h("span", { class: "tag computed" }, INTENT_LABEL[intent] ?? intent) : null, stateTag,
    h("span", { class: "muted" }, `${provider ? `${provider}, ` : ""}${nf1.format(seconds)} s`)));

  if (r.status === "clarify") {
    card.append(h("p", { class: "conclusion" }, "Antes de responder necesito precisar algo:"),
      h("ul", { class: "limits" }, ...r.questions.map((q) => h("li", {}, q))),
      ...(state.brands.length ? [h("p", { class: "muted", style: "margin-top:10px" }, `Marcas en los datos: ${state.brands.join(", ")}.`)] : []));
    return card;
  }
  if (!a) {
    card.append(h("p", { class: "error-text" }, r.message), ...r.reasons.map((t) => h("p", { class: "muted" }, t)));
    return card;
  }
  // Respuestas guardadas antes de este formato no traen estos campos.
  const figures = a.key_figures ?? [];

  const main = figures.find((f) => f.role === "titular");
  card.append(h("p", { class: "conclusion" }, ...glossify(a.conclusion, seen), main ? " " : null, main ? howButton(main, ctx, true) : null));

  const keys = figures.filter((f) => f.role === "clave");
  if (keys.length > 0) card.append(h("div", { class: "figures", role: "list", "aria-label": "Cifras clave" }, ...keys.map((f) => figureCard(f, seen, ctx))));

  // Texto e ícono: el color solo acompaña.
  if (a.certainty) {
    card.append(h("p", { class: `certainty ${a.certainty.level}` },
      h("span", { class: "cert-icon", "aria-hidden": "true" }, CERTAINTY_ICON[a.certainty.level]),
      h("span", {}, h("span", { class: "cert-title" }, "Qué tan seguro es: "), h("strong", {}, `${a.certainty.label}. `), ...glossify(a.certainty.detail, seen))));
  }

  if (a.answer) {
    const tag = h("span", { class: "tag ai" }, "Explicación redactada por IA");
    bindTip(tag, "La IA solo redacta. Cada frase se comprobó contra las cifras del sistema y las fuentes antes de mostrarse.");
    tag.setAttribute("aria-label", `Explicación redactada por IA. ${tag.getAttribute("aria-label")}`);
    card.append(h("div", { class: "synthesis" }, tag, ...a.answer.split(/\n{2,}/).map((p) => h("p", {}, ...richText(p, seen, ctx)))));
  }

  const body = h("div", { class: "sections" });
  const section = (name: string, title: string, count: number | null, ...content: Child[]) => {
    const d = h("details", { class: "section" }, h("summary", {}, title, count !== null ? h("span", { class: "count" }, String(count)) : null), h("div", { class: "section-body" }, ...content));
    sections.set(name, d);
    body.append(d);
  };

  section("findings", "Cómo se calculó cada cifra", a.findings.length,
    h("ol", { class: "findings" }, ...a.findings.map((f, i) => h("li", { class: "finding", id: `${scope}-${f.id}` },
      h("span", { class: "fid" }, String(i + 1)),
      h("div", {}, ...glossify(f.text, seen),
        f.formula ? h("p", { class: "formula" }, h("strong", {}, "Cálculo: "), f.formula) : null,
        f.calc_ids.length ? h("div", { class: "chips" }, h("span", { class: "muted" }, "Cálculo del sistema:"), ...f.calc_ids.map((c) => h("span", { class: "chip" }, c))) : null,
        idChips(f.evidence_ids, ctx))))));

  if (a.claims.length > 0) {
    const n = (v: Verdict) => a.claims.filter((c) => c.verdict === v).length;
    section("claims", "Qué dicen los documentos frente a los datos", a.claims.length,
      h("div", { class: "summary-line" }, verdictBadge("soportada"), String(n("soportada")), verdictBadge("refutada"), String(n("refutada")), verdictBadge("no_verificable"), String(n("no_verificable"))),
      h("div", { class: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "Fuente"), h("th", {}, "Qué afirma"), h("th", {}, "Qué muestran los datos"), h("th", {}, "Resultado"))),
        h("tbody", {}, ...a.claims.map((c) => h("tr", {},
          h("td", {}, idChips([c.source_id], ctx)),
          h("td", {}, c.claimed),
          h("td", {}, c.observed, h("div", { class: "muted" }, c.rationale)),
          h("td", {}, verdictBadge(c.verdict))))))));
  }

  if (a.causal) {
    const label = { a_favor: "A favor", en_contra: "En contra", sin_datos: "Sin datos" };
    section("causal", "Qué haría falta para afirmar que es la causa", a.causal.criteria.length,
      h("ul", { class: "criteria" }, ...a.causal.criteria.map((c) => h("li", {},
        h("span", { class: `verdict ${c.status === "a_favor" ? "soportada" : c.status === "en_contra" ? "refutada" : "no_verificable"}` }, label[c.status]),
        h("div", {}, h("strong", {}, c.criterion), h("p", {}, c.detail), idChips(c.evidence_ids, ctx))))));
  }

  const tri = a.triangulation.filter((t) => t.reading !== "sin_evidencia");
  if (tri.length > 0) {
    section("tri", "Qué dice cada tipo de fuente, por tema", tri.length,
      h("div", { class: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "Tema"), h("th", {}, "Reporte"), h("th", {}, "Consumidor"), h("th", {}, "Canales"), h("th", {}, "Datos de ventas"), h("th", {}, "Lectura"))),
        h("tbody", {}, ...tri.map((t) => h("tr", {},
          h("td", {}, h("strong", {}, t.theme), h("div", { class: "muted" }, t.regions.map((x) => x.region).join(", "))),
          h("td", {}, idChips(t.sources.reporte ?? [], ctx) ?? "—"),
          h("td", {}, idChips(t.sources.consumidor ?? [], ctx) ?? "—"),
          h("td", {}, idChips(t.sources.canales ?? [], ctx) ?? "—"),
          h("td", {}, t.data_signal),
          h("td", {}, READING_LABEL[t.reading] ?? t.reading)))))),
      h("p", { class: "hint" }, "Que dos tipos de fuente coincidan en la región con mayor caída indica asociación, no causa."));
  }

  if (a.hypotheses.length > 0) {
    section("hyp", "Posibles explicaciones (hipótesis)", a.hypotheses.length,
      h("ul", { class: "ai-list" }, ...a.hypotheses.map((x) => h("li", {}, h("p", {}, x.text), idChips(x.evidence_ids, ctx)))));
  }

  if (a.insufficient.length > 0 || a.caveats.length > 0) {
    section("limits", "Lo que no se puede concluir", a.insufficient.length + a.caveats.length,
      h("ul", { class: "limits" }, ...a.insufficient.map((x) => h("li", {}, x.text, idChips(x.evidence_ids, ctx))), ...a.caveats.map((c) => h("li", {}, c))));
  }

  if (a.dropped.length > 0) {
    section("dropped", "Frases de la IA que el verificador descartó", a.dropped.length,
      h("p", { class: "hint" }, "La IA escribió estas frases, pero no se pudieron respaldar con los datos o con una fuente, así que no forman parte de la respuesta."),
      h("ul", { class: "dropped-list" }, ...a.dropped.map((d) => h("li", {}, h("del", {}, d.text), h("p", { class: "reason" }, d.reason)))));
  }

  if (r.evidence.length > 0) {
    section("evidence", "Documentos consultados", r.evidence.length,
      h("div", { class: "evidence" }, ...r.evidence.map((e) => h("article", { class: `ev${e.security_flag ? " blocked-ev" : ""}`, id: `${scope}-ev-${e.id}` },
        h("header", {}, h("span", { class: "ev-id" }, e.id), h("span", { class: "muted" }, `${e.source_label}${e.region ? `, ${e.region}` : ""}`), e.security_flag ? h("span", { class: "tag state-bad" }, "Bloqueado") : null),
        h("p", {}, e.text)))));
  }

  const t = r.trace;
  section("trace", "Datos técnicos de la respuesta", null,
    h("dl", { class: "trace-grid" },
      h("dt", {}, "Decisión del verificador"), h("dd", {}, DECISION_LABEL[t.validator_decision] ?? t.validator_decision),
      h("dt", {}, "Tipo de pregunta"), h("dd", {}, `${INTENT_LABEL[t.intent] ?? t.intent} (la IA propuso ${INTENT_LABEL[t.llm_intent] ?? t.llm_intent}; decidió ${t.intent_source === "reglas" ? "el léxico de señales" : "la IA"})`),
      h("dt", {}, "Filtros"), h("dd", {}, Object.entries(t.filters).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(", ") || "ninguno"),
      h("dt", {}, "Marca"), h("dd", {}, t.brand_source === "documentos" ? "inferida de los documentos" : t.brand_source === "pregunta" ? "indicada en la pregunta" : t.brand_source === "conversacion" ? "tomada de la pregunta anterior de esta conversación" : "sin filtro"),
      h("dt", {}, "Período"), h("dd", {}, a.periods ? `${a.periods.t1} frente a ${a.periods.t2}` : `${t.months[0] ?? "?"} a ${t.months[t.months.length - 1] ?? "?"}`),
      h("dt", {}, "Modelo"), h("dd", {}, `${t.provider} / ${t.model_id}${t.fallback.length ? ` (respaldo: ${t.fallback.join("; ")})` : ""}`),
      h("dt", {}, "Datos y documentos"), h("dd", {}, `${t.dataset_ids.join(", ")}; ${t.document_ids.length} documentos`),
      h("dt", {}, "Frases descartadas"), h("dd", {}, String(t.dropped_sentences)),
      h("dt", {}, "Ejecución"), h("dd", {}, t.run_id)),
    h("details", {}, h("summary", { class: "muted" }, "Ver JSON completo"), h("pre", { class: "raw" }, JSON.stringify(r, null, 2))));

  more = h("details", { class: "more" }, h("summary", {}, "Ver detalle: cálculos, fuentes y verificación"), body);
  card.append(more);

  const actions: HTMLElement[] = followUps(r).map((q) => h("button", { class: "btn small", type: "button", onclick: () => void ask(q) }, q));
  if (intent === "quantitative") actions.unshift(h("button", { class: "btn small primary", type: "button", onclick: () => showView("stats") }, "Ver en estadísticas"));
  if (actions.length) card.append(h("div", { class: "row", style: "margin-top:16px" }, ...actions));
  return card;
}

function showView(view: "chat" | "stats") {
  $("view-chat").hidden = view !== "chat";
  $("view-stats").hidden = view !== "stats";
  $("tab-chat").setAttribute("aria-selected", String(view === "chat"));
  $("tab-stats").setAttribute("aria-selected", String(view === "stats"));
  if (view === "stats") void loadStats();
}

let statsSeq = 0;

const FILTER_KEYS = ["brand", "region", "canal", "presentacion"] as const;
type FilterKey = (typeof FILTER_KEYS)[number];

/** Rellena un selector conservando la elección si sigue disponible. */
function fillSelect(key: FilterKey, values: string[], allLabel: string | null) {
  const select = $<HTMLSelectElement>(`stats-${key}`);
  if (state.stats[key] && !values.includes(state.stats[key])) state.stats[key] = "";
  select.replaceChildren(
    ...(allLabel ? [h("option", { value: "" }, allLabel)] : []),
    ...values.map((v) => h("option", { value: v, selected: v === state.stats[key] }, v)),
  );
}

// Las opciones salen de los datasets seleccionados: un CSV propio trae sus valores.
function renderFilters(facts: Facts) {
  const d = facts.dimensions;
  fillSelect("brand", d.brands, "Todas las marcas");
  fillSelect("region", d.regions, "Todas");
  fillSelect("canal", d.canales, "Todos");
  fillSelect("presentacion", d.presentaciones, "Todas");
  renderCompare(facts);
}

/** Valor de cada opción: «desde|corte|hasta». */
function renderCompare(facts: Facts) {
  const options = comparisonOptions(facts.available_months);
  const key = (o: { desde: string; corte: string; hasta: string }) => `${o.desde}|${o.corte}|${o.hasta}`;
  if (!options.some((o) => key(o) === state.stats.compare)) {
    const fallback = defaultComparison(options, facts.available_months, facts.quarter_split);
    state.stats.compare = fallback ? key(fallback) : "";
  }
  const groups = new Map<string, typeof options>();
  for (const o of options) groups.set(o.group, [...(groups.get(o.group) ?? []), o]);
  $("stats-compare").replaceChildren(
    ...(options.length === 0 ? [h("option", { value: "" }, "Todo el período disponible")] : []),
    ...[...groups.entries()].map(([group, list]) => h("optgroup", { label: group },
      ...list.map((o) => h("option", { value: key(o), selected: key(o) === state.stats.compare }, o.label)))),
  );
}

async function loadStats() {
  if ($("view-stats").hidden) return;
  const seq = ++statsSeq;
  const params = new URLSearchParams({ datasets: [...state.selectedDatasets].join(",") });
  for (const key of FILTER_KEYS) if (state.stats[key]) params.set(key, state.stats[key]);
  const [desde, corte, hasta] = state.stats.compare.split("|");
  if (desde && corte && hasta) { params.set("desde", desde); params.set("corte", corte); params.set("hasta", hasta); }
  try {
    let facts = await api<Facts>(`/api/facts?${params}`);
    // Primera carga sin comparación elegida: se elige la de por defecto y se vuelve a pedir.
    if (!state.stats.compare) {
      renderCompare(facts);
      const [d, c, h2] = state.stats.compare.split("|");
      if (d && c && h2) { params.set("desde", d); params.set("corte", c); params.set("hasta", h2); facts = await api<Facts>(`/api/facts?${params}`); }
    }
    if (seq !== statsSeq) return;
    renderFilters(facts);
    renderStats(facts);
  } catch (error) {
    $("kpis").replaceChildren(h("p", { class: "error-text" }, (error as Error).message));
  }
}

function rowsFor(facts: Facts) {
  const metric = state.stats.metric;
  return facts[state.stats.dim].map((r) => metric === "unidades"
    ? { key: r.key, T1: r.unitsT1, T2: r.unitsT2, abs: r.unitsT2 - r.unitsT1, pct: r.unitsPct }
    : { key: r.key, T1: r.T1, T2: r.T2, abs: r.abs, pct: r.pct });
}

const PERIOD: { a: PeriodName; b: PeriodName } = { a: describePeriod([]), b: describePeriod([]) };

function renderStats(facts: Facts) {
  const metric = state.stats.metric;
  const t = facts.totals;
  const total = metric === "unidades" ? { T1: t.unitsT1, T2: t.unitsT2, pct: t.unitsPct } : { T1: t.T1, T2: t.T2, pct: t.pct };
  const rows = rowsFor(facts);
  const ranked = [...rows].filter((r) => r.pct !== null).sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0));
  const worst = ranked[0];
  const dimName = { byRegion: "región", byChannel: "canal", byPresentation: "presentación" }[state.stats.dim];
  const delta = (v: number | null) => h("span", { class: `delta ${(v ?? 0) < 0 ? "down" : "up"}` }, `${(v ?? 0) < 0 ? "▼" : "▲"} ${pct(v)}`);

  const split = facts.months.indexOf(facts.quarter_split);
  const t1Months = facts.months.slice(0, split + 1);
  const t2Months = facts.months.slice(split + 1);
  PERIOD.a = describePeriod(t1Months);
  PERIOD.b = describePeriod(t2Months);
  const { a, b } = PERIOD;
  const periods = `Se compara ${a.the} (${a.months}) con ${b.the} (${b.months}).`;
  const metricName = metric === "unidades" ? "unidades" : "ventas netas";
  const variation = `Variación % = (valor ${ofPeriod(b)} ÷ valor ${ofPeriod(a)} − 1) × 100.`;
  const uneven = t1Months.length !== t2Months.length ? "\nOjo: los dos períodos tienen distinta duración; la comparación de totales no es pareja." : "";
  const label = (text: string, explain: string) => h("span", { class: "label" }, text, info(explain));

  $("kpis").replaceChildren(
    h("div", { class: "kpi" },
      label(`${metric === "unidades" ? "Unidades" : "Ventas netas"}, ${b.short}`, `Suma de ${metricName} ${ofPeriod(b)}. M = millones de pesos.\n${variation}\n${periods}${uneven}`),
      h("span", { class: "value" }, compact(total.T2, metric)), delta(total.pct)),
    h("div", { class: "kpi" },
      label(`Unidades, ${b.short}`, `Suma de unidades ${ofPeriod(b)}; una fila sin unidades cuenta como 0.\n${variation}\n${periods}${uneven}`),
      h("span", { class: "value" }, compact(t.unitsT2, "unidades")), delta(t.unitsPct)),
    h("div", { class: "kpi" },
      label("Precio promedio por unidad", `Ventas netas ÷ unidades, calculado en cada período.\nVariación % = (precio ${ofPeriod(b)} ÷ precio ${ofPeriod(a)} − 1) × 100.\nNo es un precio de lista: también cambia si cambia la mezcla de presentaciones o canales.`),
      h("span", { class: "value" }, pct(t.pricePct)), h("span", { class: "muted" }, `variación ${comparePeriods(a, b)}`)),
    ...(worst ? [h("div", { class: "kpi" },
      label(`${dimName[0]!.toUpperCase()}${dimName.slice(1)} con ${(worst.pct ?? 0) < 0 ? "mayor caída" : "menor variación"}`, `Para cada ${dimName} se calcula la variación % de ${metricName} y se muestra la más baja.\n${variation}\nEs una comparación descriptiva: no indica la causa.`),
      h("span", { class: "value" }, worst.key), delta(worst.pct))] : []),
    h("div", { class: "kpi" },
      label("Filas válidas", "Filas que pasan las reglas de calidad A1–A4 (sin duplicados, mes válido, venta numérica y sin negativos).\nLas filas apartadas por errores no entran en ningún cálculo. El total de filas es del dataset completo, sin filtros."),
      h("span", { class: "value" }, nf0.format(facts.quality.clean_rows)), h("span", { class: "muted" }, `de ${nf0.format(facts.quality.raw_rows)}; ${facts.quality.quarantined.length} apartadas por errores`)),
  );

  cardInfo("bridge", `Puente (cascada): parte del total ${ofPeriod(a)} y suma lo que ganó o perdió cada ${dimName}, hasta llegar al total ${ofPeriod(b)}.\n${periods}`);
  cardInfo("bars", `Para cada ${dimName}: ${variation}\nCompara el ritmo de cambio entre categorías de distinto tamaño; la barra más intensa es la de mayor caída.`);
  cardInfo("trend", `Suma de ${metricName} de cada mes. La línea vertical separa los dos períodos.\n${periods}`);
  cardInfo("stats-table", `Diferencia = valor ${ofPeriod(b)} − valor ${ofPeriod(a)}.\n${variation}\nAparece «n/d» si el primer período es 0, porque no se puede dividir.`);
  cardInfo("quality", "Reglas aplicadas a cada fila antes de calcular.\nA1–A4 apartan la fila (no se usa).\nA5–A10 corrigen o informan sin descartar la fila.");

  $("bridge-title").textContent = `Qué explica el cambio ${comparePeriods(a, b)}`;
  $("bridge-sub").textContent = `${metric === "unidades" ? "Unidades" : "Ventas netas"} por ${dimName}: cada barra suma o resta su diferencia.`;
  $("bridge").replaceChildren(bridgeChart(total.T1, total.T2, [...rows].sort((a, b) => a.abs - b.abs), metric), legend(true));
  $("bars").replaceChildren(barsChart(ranked, worst?.key ?? null), legend(false));
  renderTrend(facts, metric, state.stats.dim === "byRegion" ? (worst?.key ?? null) : null);

  $("stats-table").replaceChildren(h("div", { class: "table-wrap" }, h("table", {},
    h("thead", {}, h("tr", {}, h("th", {}, dimName), h("th", { class: "num" }, a.short), h("th", { class: "num" }, b.short), h("th", { class: "num" }, "Diferencia"), h("th", { class: "num" }, "Variación %"))),
    h("tbody", {}, ...ranked.map((r) => h("tr", {}, h("td", {}, r.key), h("td", { class: "num" }, amount(r.T1, metric)), h("td", { class: "num" }, amount(r.T2, metric)), h("td", { class: "num" }, amount(r.abs, metric)), h("td", { class: "num" }, pct(r.pct))))))));

  const QUALITY: Record<string, string> = {
    A1: "Registros duplicados", A2: "Mes inválido", A3: "Venta no numérica", A4: "Valores negativos", A5: "Marca escrita distinto",
    A6: "Espacios en región", A7: "Espacios en otros campos", A8: "Unidades faltantes", A9: "BOM en el archivo",
    A10: "Nombres escritos distinto (unificados)",
  };
  $("quality").replaceChildren(
    h("ul", { class: "quality-list" }, ...Object.entries(QUALITY).map(([code, label]) => h("li", {}, h("span", { class: "code" }, code), h("span", {}, label), h("strong", {}, String(facts.quality.counts[code] ?? 0))))),
    h("p", { class: "hint" }, "A1–A4 apartan la fila y no entra en los cálculos; A5–A10 se corrigen y se informan."),
  );
}

function legend(withTotal: boolean): HTMLElement {
  return h("div", { class: "chart-legend" },
    h("span", { style: "--swatch: var(--neg)" }, "Caída"),
    h("span", { style: "--swatch: var(--pos)" }, "Crecimiento"),
    withTotal ? h("span", { style: "--swatch: var(--gray-mark)" }, "Total del período") : null);
}

/** Barra con esquinas redondeadas solo en el extremo del dato (base recta). */
function barPath(x: number, y: number, w: number, hgt: number, r: number, end: "left" | "right" | "top" | "bottom"): string {
  const rr = Math.max(0, Math.min(r, w / 2, hgt / 2));
  if (end === "right") return `M${x},${y}h${w - rr}a${rr},${rr} 0 0 1 ${rr},${rr}v${hgt - 2 * rr}a${rr},${rr} 0 0 1 -${rr},${rr}h-${w - rr}z`;
  if (end === "left") return `M${x + w},${y}h-${w - rr}a${rr},${rr} 0 0 0 -${rr},${rr}v${hgt - 2 * rr}a${rr},${rr} 0 0 0 ${rr},${rr}h${w - rr}z`;
  if (end === "top") return `M${x},${y + hgt}v-${hgt - rr}a${rr},${rr} 0 0 1 ${rr},-${rr}h${w - 2 * rr}a${rr},${rr} 0 0 1 ${rr},${rr}v${hgt - rr}z`;
  return `M${x},${y}v${hgt - rr}a${rr},${rr} 0 0 0 ${rr},${rr}h${w - 2 * rr}a${rr},${rr} 0 0 0 ${rr},-${rr}v-${hgt - rr}z`;
}

function bridgeChart(t1: number, t2: number, rows: Array<{ key: string; abs: number; pct: number | null }>, metric: string): SVGSVGElement {
  const W = 860, H = 300, left = 76, right = 16, top = 24, bottom = 44;
  type Step = { label: string; from: number; to: number; kind: "total" | "delta"; abs: number; pct: number | null };
  const steps: Step[] = [{ label: PERIOD.a.short, from: 0, to: t1, kind: "total", abs: t1, pct: null }];
  let run = t1;
  for (const r of rows) { steps.push({ label: r.key, from: run, to: run + r.abs, kind: "delta", abs: r.abs, pct: r.pct }); run += r.abs; }
  steps.push({ label: PERIOD.b.short, from: 0, to: t2, kind: "total", abs: t2, pct: null });
  const levels = steps.flatMap((st) => (st.kind === "total" ? [st.to] : [st.from, st.to]));
  const lo = Math.min(...levels), hi = Math.max(...levels);
  const pad = (hi - lo) * 0.3 || hi * 0.05;
  const yMin = Math.max(0, lo - pad), yMax = hi + pad * 0.4;
  const y = (v: number) => top + (1 - (v - yMin) / (yMax - yMin)) * (H - top - bottom);
  const band = (W - left - right) / steps.length;
  const bw = Math.min(56, band * 0.56);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Puente de ${compact(t1, metric)} ${ofPeriod(PERIOD.a).replace(/^de/, "en")} a ${compact(t2, metric)} ${ofPeriod(PERIOD.b).replace(/^de/, "en")}` });
  for (let i = 0; i <= 4; i++) {
    const v = yMin + ((yMax - yMin) * i) / 4;
    svg.append(s("line", { class: "grid", x1: left, x2: W - right, y1: y(v), y2: y(v) }), s("text", { x: left - 8, y: y(v) + 4, "text-anchor": "end", class: "muted-text" }, compact(v, metric)));
  }
  steps.forEach((st, i) => {
    const cx = left + band * i + band / 2;
    const x = cx - bw / 2;
    if (st.kind === "total") {
      const yTop = y(st.to);
      const p = s("path", { class: "mark", d: barPath(x, yTop, bw, H - bottom - yTop, 4, "top"), fill: "var(--gray-mark)" });
      bindTip(p, `${st.label}: ${amount(st.to, metric)}`);
      svg.append(p, s("text", { x: cx, y: yTop - 6, "text-anchor": "middle", "font-weight": 700 }, compact(st.to, metric)));
    } else {
      const y1 = y(Math.max(st.from, st.to)), y2 = y(Math.min(st.from, st.to));
      const hgt = Math.max(2, y2 - y1);
      const neg = st.abs < 0;
      const p = s("path", { class: "mark", d: barPath(x, y1, bw, hgt, 4, neg ? "bottom" : "top"), fill: neg ? "var(--neg)" : "var(--pos)" });
      bindTip(p, `${st.label}: ${amount(st.abs, metric)} (${pct(st.pct)})\nLo que ganó o perdió ${st.label} ${comparePeriods(PERIOD.a, PERIOD.b)}.`);
      svg.append(p, s("text", { x: cx, y: neg ? y2 + 15 : y1 - 6, "text-anchor": "middle" }, `${st.abs > 0 ? "+" : ""}${compact(st.abs, metric)}`));
    }
    if (i < steps.length - 1) svg.append(s("line", { class: "connector", x1: x + bw, x2: x + band, y1: y(st.to), y2: y(st.to) }));
    svg.append(s("text", { x: cx, y: H - bottom + 18, "text-anchor": "middle" }, st.label));
  });
  svg.append(s("text", { x: left, y: H - 6, class: "muted-text" }, `El eje empieza en ${compact(yMin, metric)} para que las variaciones sean visibles.`));
  return svg;
}

function barsChart(rows: Array<{ key: string; pct: number | null }>, worst: string | null): SVGSVGElement {
  const W = 420, rowH = 34, top = 6, labelW = 96, valueW = 66;
  const H = top + rows.length * rowH + 10;
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.pct ?? 0)));
  const plotL = labelW + valueW, plotR = W - valueW;
  const zero = (plotL + plotR) / 2;
  const scale = (v: number) => (v / max) * ((plotR - plotL) / 2);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Variación porcentual por categoría" });
  svg.append(s("line", { class: "zero", x1: zero, x2: zero, y1: 0, y2: H - 8 }));
  rows.forEach((r, i) => {
    const v = r.pct ?? 0;
    const yy = top + i * rowH + 7;
    const w = Math.max(2, Math.abs(scale(v)));
    const neg = v < 0;
    const x = neg ? zero - w : zero;
    const strong = r.key === worst;
    const p = s("path", { class: "mark", d: barPath(x, yy, w, 20, 4, neg ? "left" : "right"), fill: neg ? "var(--neg)" : "var(--pos)", opacity: strong ? 1 : 0.55 });
    bindTip(p, `${r.key}: ${pct(v)}\nVariación % = (valor ${ofPeriod(PERIOD.b)} ÷ valor ${ofPeriod(PERIOD.a)} − 1) × 100`);
    svg.append(
      s("text", { x: 0, y: yy + 14, "font-weight": strong ? 700 : 400 }, r.key),
      p,
      s("text", { x: neg ? x - 6 : x + w + 6, y: yy + 14, "text-anchor": neg ? "end" : "start", "font-weight": strong ? 700 : 400 }, pct(v)),
    );
  });
  return svg;
}

function renderTrend(facts: Facts, metric: string, worst: string | null) {
  const pick = (m: { venta: number; unidades: number }) => (metric === "unidades" ? m.unidades : m.venta);
  const byRegion = state.stats.dim === "byRegion" && Object.keys(facts.monthlyByRegion).length > 1;
  const series = byRegion
    ? Object.entries(facts.monthlyByRegion).map(([key, list]) => ({ key, points: list.map(pick), emphasis: key === worst }))
    : [{ key: "Total", points: facts.monthly.map(pick), emphasis: true }];
  $("trend-sub").textContent = byRegion ? "Por región; resaltada la de mayor caída, el resto en gris." : "Total del filtro seleccionado.";
  const months = facts.months;
  const W = 420, H = 230, left = 58, right = 74, top = 14, bottom = 30;
  const all = series.flatMap((x) => x.points);
  const lo = Math.min(...all) * 0.9, hi = Math.max(...all) * 1.05;
  const x = (i: number) => left + (i / Math.max(1, months.length - 1)) * (W - left - right);
  const y = (v: number) => top + (1 - (v - lo) / (hi - lo || 1)) * (H - top - bottom);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Evolución mensual" });
  for (let i = 0; i <= 3; i++) {
    const v = lo + ((hi - lo) * i) / 3;
    svg.append(s("line", { class: "grid", x1: left, x2: W - right, y1: y(v), y2: y(v) }), s("text", { x: left - 6, y: y(v) + 4, "text-anchor": "end", class: "muted-text" }, compact(v, metric)));
  }
  const split = months.indexOf(facts.quarter_split);
  if (split >= 0 && split < months.length - 1) {
    const sx = (x(split) + x(split + 1)) / 2;
    svg.append(s("line", { class: "connector", x1: sx, x2: sx, y1: top, y2: H - bottom }),
      s("text", { x: sx - 4, y: top + 10, "text-anchor": "end", class: "muted-text" }, PERIOD.a.short),
      s("text", { x: sx + 4, y: top + 10, class: "muted-text" }, PERIOD.b.short));
  }
  for (const [i, m] of months.entries()) svg.append(s("text", { x: x(i), y: H - 10, "text-anchor": "middle", class: "muted-text" }, describePeriod([m]).short.split(" ")[0]!));
  for (const ser of [...series].sort((a, b) => Number(a.emphasis) - Number(b.emphasis))) {
    const d = ser.points.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join("");
    const color = ser.emphasis ? "var(--brand)" : "var(--gray-mark)";
    svg.append(s("path", { d, fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    ser.points.forEach((v, i) => {
      const dot = s("circle", { class: "mark", cx: x(i), cy: y(v), r: ser.emphasis ? 4 : 3, fill: color, stroke: "#fff", "stroke-width": 2 });
      bindTip(dot, `${ser.key}, ${months[i]}: ${amount(v, metric)}`);
      svg.append(dot);
    });
  }
  // Etiquetas al final de cada línea, separadas al menos 13 px para que no se pisen.
  const labels = series
    .map((ser) => ({ ser, y: y(ser.points[ser.points.length - 1] ?? 0) + 4 }))
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) labels[i]!.y = Math.max(labels[i]!.y, labels[i - 1]!.y + 13);
  for (const { ser, y: ly } of labels) {
    svg.append(s("text", { x: W - right + 6, y: ly, "font-weight": ser.emphasis ? 700 : 400, class: ser.emphasis ? "" : "muted-text" }, ser.key));
  }
  $("trend").replaceChildren(svg);
}

function bindSegmented(attr: "dim" | "metric") {
  const group = document.querySelectorAll<HTMLButtonElement>(`#view-stats button[data-${attr}]`);
  for (const button of group) button.addEventListener("click", () => {
    for (const b of group) b.setAttribute("aria-checked", String(b === button));
    if (attr === "dim") state.stats.dim = button.dataset.dim as typeof state.stats.dim;
    else state.stats.metric = button.dataset.metric as typeof state.stats.metric;
    void loadStats();
  });
}

/** Deshabilita los proveedores sin clave o caídos; una elección guardada que ya no sirve vuelve a «Automático». */
function applyProviderHealth(providers: Health["providers"], defaultProvider: string | null = null) {
  const select = $<HTMLSelectElement>("llm-provider");
  const available = new Map(providers.map((p) => [p.provider, p.available]));
  for (const option of [...select.options]) {
    if (option.value === "auto") {
      const label = defaultProvider ? PROVIDER_LABELS[defaultProvider] : null;
      option.textContent = label ? `Automático (${label})` : "Automático";
      continue;
    }
    option.dataset.label ??= option.textContent ?? option.value;
    const ok = available.get(option.value) === true;
    option.disabled = !ok;
    option.textContent = ok ? option.dataset.label : `${option.dataset.label} · no disponible`;
  }
  if (state.llmProvider !== "auto" && available.get(state.llmProvider) !== true) {
    state.llmProvider = "auto";
    select.value = "auto";
    localStorage.setItem(PROVIDER_KEY, "auto");
  }
}

async function loadHealth() {
  try {
    const health = await api<Health>("/api/health");
    state.brands = health.brands;
    state.defaultBrand = health.document_brand ?? "";
    state.stats.brand = state.defaultBrand;
    applyProviderHealth(health.providers ?? [], health.default_provider ?? null);
    $("logout").hidden = !health.login;
  } catch {
    // Sin health, las marcas quedan vacías; el error se verá al consultar.
  }
}

function bindEvents() {
  const provider = $<HTMLSelectElement>("llm-provider");
  provider.value = state.llmProvider;
  provider.addEventListener("change", () => {
    state.llmProvider = provider.value as LlmProviderChoice;
    localStorage.setItem(PROVIDER_KEY, state.llmProvider);
  });

  const ta = $<HTMLTextAreaElement>("query");
  ta.addEventListener("input", autoGrow);
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void ask(ta.value); }
  });
  $("ask-form").addEventListener("submit", (e) => { e.preventDefault(); void ask(ta.value); });
  $("tab-chat").addEventListener("click", () => showView("chat"));
  $("tab-stats").addEventListener("click", () => showView("stats"));
  $("toggle-sidebar").addEventListener("click", () => {
    const collapsed = document.querySelector(".shell")!.classList.toggle("collapsed");
    $("toggle-sidebar").setAttribute("aria-expanded", String(!collapsed));
  });
  $("new-chat").addEventListener("click", newConversation);
  $("logout").addEventListener("click", async () => {
    await fetch(`${API}/api/logout`, { method: "POST", credentials: "include" }).catch(() => undefined);
    location.replace("/login");
  });
  $("clear-history").addEventListener("click", () => {
    if (!window.confirm("¿Borrar todas las conversaciones guardadas en este navegador?")) return;
    conversations = [];
    saveConversations();
    newConversation();
  });
  const sidebar = $("sidebar");
  sidebar.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types ?? [])].includes("Files")) e.preventDefault(); });
  sidebar.addEventListener("drop", (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    routeFiles(e.dataTransfer.files);
  });
  for (const key of FILTER_KEYS) {
    $(`stats-${key}`).addEventListener("change", (e) => { state.stats[key] = (e.target as HTMLSelectElement).value; void loadStats(); });
  }
  $("stats-compare").addEventListener("change", (e) => { state.stats.compare = (e.target as HTMLSelectElement).value; void loadStats(); });
  bindChatDrop();
  bindRemoveAll();
  bindSegmented("dim");
  bindSegmented("metric");
}

/** Mantiene la barra al día con cambios hechos en otra pestaña o por la API. */
let refreshing = false;
async function refreshFiles() {
  // No redibujar durante una pregunta, una confirmación abierta o una carga.
  if (refreshing || state.busy || document.hidden || uploadCard || document.querySelector("#sidebar .confirm")) return;
  refreshing = true;
  const snapshot = () => JSON.stringify([state.datasets.map((d) => d.id), state.documents.map((d) => d.id)]);
  const before = snapshot();
  try {
    await Promise.all([loadDatasets(), loadDocuments()]);
    if (snapshot() !== before) void loadStats();
  } catch {
    // Se reintenta en el próximo ciclo.
  } finally {
    refreshing = false;
  }
}

async function init() {
  loadConversations();
  renderHistory();
  bindEvents();
  await loadHealth();
  await Promise.allSettled([loadDatasets(), loadDocuments()]);
  $<HTMLTextAreaElement>("query").focus();
  window.addEventListener("focus", () => void refreshFiles());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refreshFiles(); });
  window.setInterval(() => void refreshFiles(), 15_000);
}

void init();
