import manifestJson from "../data/manifest.json";
import type { AnswerDraft } from "./answer_schema";
import { computeFacts, type AnalyticsFilters } from "./analytics";
import {
  DEFAULT_DATASET_ID,
  listDatasets,
  loadSelectedData,
  type DatasetEnv,
  type DatasetMeta,
  type SelectedData,
} from "./datasets";
import { BRAND_NAMES, deriveDimensions } from "./catalog";
import { listDocuments, loadChunks, type DocumentEnv } from "./document_store";
import { documentSubjectBrand, SOURCE_LABELS, sourceOf } from "./claims";
import { securityReason } from "./documents";
import { AmbiguousQuery, DataContractError } from "./errors";
import { retrieveEvidence } from "./evidence";
import { generateAnswer } from "./generate";
import { cueIntents, extractIntent } from "./intent";
import {
  createLlm,
  type LlmEnv,
  type LlmProviderChoice,
  ProviderUnavailableError,
  modelIdFor,
  providerOrder,
} from "./llm";
import { calendarQuarters, planPeriods, type Window } from "./quarters";
import { comparePeriods, describePeriod } from "./periods";
import { normalizeSales } from "./quality";
import { exactNamesIn, foldText } from "./text";
import { validateAnswer } from "./validate";
import type { DataManifest, EvidenceChunk, Quarter } from "./types";
import { PROMPT_VERSION } from "../prompts/system";

const manifest = manifestJson as DataManifest;

export type AssistantEnv = LlmEnv & DatasetEnv & DocumentEnv;

export interface Trace {
  run_id: string;
  timestamp: string;
  dataset_ids: string[];
  document_ids: string[];
  csv_sha256: string;
  months: string[];
  quarter_split: string;
  prompt_version: string;
  model_id: string;
  model_digest: string | null;
  provider: string;
  fallback: string[];
  filters: AnalyticsFilters;
  brands: string[];
  intent: string;
  llm_intent: string;
  intent_source: "llm" | "reglas" | "";
  brand_source: "pregunta" | "conversacion" | "documentos" | "sin_filtro";
  calc_ids: string[];
  evidence_ids: string[];
  dropped_sentences: number;
  validator_decision: "approved" | "abstain" | "clarify" | "error";
  reasons: string[];
}

export interface EvidenceView {
  id: string;
  text: string;
  source: string;
  source_label: string;
  region: string | null;
  security_flag: boolean;
  score: number;
}

export interface AskResponse {
  status: "ok" | "abstain" | "clarify" | "error";
  answer: AnswerDraft | null;
  message: string;
  questions: string[];
  reasons: string[];
  evidence: EvidenceView[];
  trace: Trace;
  /** Solo en `error`: código HTTP. La API lo usa y no lo envía en el cuerpo. */
  httpStatus?: ErrorStatus;
}

export type ErrorStatus = 400 | 500 | 503;

/** Entrada o datos no válidos → 400; proveedor de LLM caído → 503; resto → 500. */
function errorStatus(error: unknown): ErrorStatus {
  if (error instanceof ProviderUnavailableError) return 503;
  if (error instanceof DataContractError) return 400;
  return 500;
}

function newTrace(
  env: AssistantEnv,
  filters: AnalyticsFilters = {},
  selected?: SelectedData,
  providerChoice: LlmProviderChoice = "auto",
): Trace {
  const datasets = selected?.datasets ?? [];
  const firstProvider = providerOrder(env, providerChoice)[0] ?? "local";
  return {
    run_id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    dataset_ids: datasets.map((dataset) => dataset.id).length > 0
      ? datasets.map((dataset) => dataset.id)
      : [DEFAULT_DATASET_ID],
    document_ids: [],
    csv_sha256: datasets.map((dataset) => dataset.sha256).join(",") || manifest.csv_sha256,
    months: selected?.months ?? [],
    quarter_split: selected?.quarterSplit ?? "",
    prompt_version: PROMPT_VERSION,
    model_id: modelIdFor(env, firstProvider),
    model_digest: firstProvider === "local" ? (env.LLM_MODEL_DIGEST ?? null) : null,
    provider: providerChoice === "auto" ? (env.LLM_PROVIDER ?? "auto") : providerChoice,
    fallback: [],
    filters,
    brands: [],
    intent: "",
    llm_intent: "",
    intent_source: "",
    brand_source: "sin_filtro",
    calc_ids: [],
    evidence_ids: [],
    dropped_sentences: 0,
    validator_decision: "error",
    reasons: [],
  };
}

function abstain(
  trace: Trace,
  reasons: string[],
  evidence: AskResponse["evidence"],
  intent: AnswerDraft["answer_type"],
): AskResponse {
  const answer: AnswerDraft = {
    answer_type: intent,
    conclusion: "No puedo dar una respuesta verificada con la evidencia disponible.",
    key_figures: [],
    certainty: null,
    periods: null,
    answer: "",
    finding_ids: [],
    findings: [],
    claims: [],
    causal: null,
    triangulation: [],
    hypotheses: [],
    insufficient: reasons.map((text) => ({ text, evidence_ids: [] })),
    caveats: ["La respuesta fue bloqueada por el validador; no se muestran cifras no verificadas."],
    security_flags: [],
    dropped: [],
  };
  trace.validator_decision = "abstain";
  trace.reasons = reasons;
  return {
    status: "abstain",
    answer,
    message: "Respuesta bloqueada por validación",
    questions: [],
    reasons,
    evidence,
    trace,
  };
}

function toView(chunk: EvidenceChunk, score: number): EvidenceView {
  const source = sourceOf(chunk);
  return {
    id: chunk.id,
    text: chunk.text,
    source,
    source_label: SOURCE_LABELS[source],
    region: chunk.region,
    security_flag: chunk.security_flag,
    score,
  };
}

/** Preguntas sobre el propio sistema: se responden con el inventario real de fuentes. */
const HELP_PATTERN =
  /^\s*(hola|buen[oa]s|ayuda|help)\b|qu[eé] (puedes|sabes) (hacer|responder|analizar)|c[oó]mo (funcionas|te uso)|qu[eé] (datos|documentos|fuentes|informaci[oó]n) (hay|tienes|usas|tengo|cargaste)/i;

function helpResponse(
  trace: Trace,
  selected: SelectedData,
  dims: ReturnType<typeof deriveDimensions>,
  documents: Awaited<ReturnType<typeof listDocuments>>,
  chunks: EvidenceChunk[],
): AskResponse {
  const first = selected.months[0] ?? "?";
  const last = selected.months[selected.months.length - 1] ?? "?";
  const docs = documents.filter((doc) => chunks.some((chunk) => chunk.doc_id === doc.id));
  const answer: AnswerDraft = {
    answer_type: "insufficient",
    conclusion:
      `Puedo analizar las ventas de ${dims.brands.join(", ")} entre ${first} y ${last} ` +
      `(trimestres: ${calendarQuarters(selected.months).map((q) => q.label).join(", ") || "ninguno completo"}; por defecto comparo ${comparePeriods(describePeriod(selected.months.filter((m) => m <= selected.quarterSplit)), describePeriod(selected.months.filter((m) => m > selected.quarterSplit)))}) ` +
      `y contrastarlas con ${docs.length === 1 ? "1 documento" : `${docs.length} documentos`}. Pregúntame, por ejemplo, qué región, canal o presentación cayó más, ` +
      "qué explica una caída, si un reporte coincide con los datos o si se puede afirmar que algo causó un cambio.",
    key_figures: [],
    certainty: null,
    periods: null,
    answer: "",
    finding_ids: [],
    findings: [
      {
        id: "F1",
        kind: "alcance",
        text: `Datos: ${selected.rows.length} filas de ${selected.datasets.map((d) => d.name).join(", ")}; regiones ${dims.regions.join(", ")}; canales ${dims.canales.join(", ")}; presentaciones ${dims.presentaciones.join(", ")}.`,
        calc_ids: ["dataset_range"],
        evidence_ids: [],
      },
      {
        id: "F2",
        kind: "alcance",
        text: `Documentos: ${docs.map((doc) => `${doc.name} (${doc.source}, ${doc.chunk_count} fragmentos${doc.flagged_count ? `, ${doc.flagged_count} bloqueado` : ""})`).join("; ") || "ninguno seleccionado"}.`,
        calc_ids: [],
        evidence_ids: [],
      },
      {
        id: "F3",
        kind: "alcance",
        text: "Tipos de pregunta: cálculos y comparaciones (ventas o unidades), explicaciones con evidencia de documentos, contraste de un documento contra los datos y evaluación de causalidad. Puedes cargar más CSV o documentos desde la barra lateral.",
        calc_ids: [],
        evidence_ids: [],
      },
    ],
    claims: [],
    causal: null,
    triangulation: [],
    hypotheses: [],
    insufficient: [],
    caveats: [],
    security_flags: [],
    dropped: [],
  };
  trace.intent = "help";
  trace.validator_decision = "approved";
  trace.document_ids = docs.map((doc) => doc.id);
  return { status: "ok", answer, message: "Ayuda", questions: [], reasons: [], evidence: [], trace };
}

export async function ask(
  query: string,
  env: AssistantEnv,
  datasetIds?: string[],
  documentIds?: string[],
  context?: { brand?: string | null },
  providerChoice: LlmProviderChoice = "auto",
): Promise<AskResponse> {
  const llm = createLlm(env, providerChoice);
  let trace = newTrace(env, {}, undefined, providerChoice);

  // Se revisa antes de elegir ruta: ni la ayuda ni el LLM pueden ejecutar
  // instrucciones incrustadas por quien pregunta.
  const injection = securityReason(query);
  if (injection) {
    const reason = `La pregunta contiene una instrucción (${injection}); el texto del usuario nunca se ejecuta.`;
    trace.intent_source = "reglas";
    trace.validator_decision = "abstain";
    trace.reasons = [reason];
    return {
      status: "abstain",
      answer: null,
      message: "No sigo instrucciones incluidas en la pregunta. Reformúlala como una pregunta sobre las ventas o los documentos cargados.",
      questions: [],
      reasons: [reason],
      evidence: [],
      trace,
    };
  }

  try {
    const selected = await loadSelectedData(env, datasetIds);
    trace = newTrace(env, {}, selected, providerChoice);

    const chunks = await loadChunks(env, documentIds);
    const dimensions = deriveDimensions(selected.rows);
    // Dos marcas citadas literalmente (Peña / Pena) se analizan por separado:
    // plegarlas por la tilde mezclaría dos series con signo opuesto.
    const mentionedBrands = exactNamesIn(query, dimensions.brands);
    const multiBrand = mentionedBrands.length > 1;
    if (HELP_PATTERN.test(query)) {
      return helpResponse(trace, selected, dimensions, await listDocuments(env), chunks);
    }
    const intentResult = await extractIntent(query, llm, dimensions);
    const { extracted } = intentResult;
    let intent = extracted.intent;
    const topCue = cueIntents(query)[0];
    if (multiBrand && topCue !== "reliability" && topCue !== "contrast") intent = "quantitative";
    // Los documentos hablan de una marca concreta. Si la pregunta no nombra
    // marca y combina documentos, se usa esa marca para no contrastar un
    // reporte de Brío contra el universo de todas las marcas.
    let brandSource: Trace["brand_source"] = extracted.filters.brand ? "pregunta" : "sin_filtro";
    const filters = { ...extracted.filters };
    if (multiBrand) {
      filters.brand = null;
      brandSource = "pregunta";
    }
    // Pregunta de seguimiento en un chat ("¿y por presentación?"): si no nombra
    // marca, conserva la del turno anterior de la misma conversación.
    const contextBrand = context?.brand && dimensions.brands.includes(context.brand) ? context.brand : null;
    if (!filters.brand && contextBrand) {
      filters.brand = contextBrand;
      brandSource = "conversacion";
    }
    const documentBrand = documentSubjectBrand(chunks, dimensions.brands);
    const queryWords = new Set(foldText(query).match(/[\p{L}\p{N}-]+/gu) ?? []);
    const queryMentionsBrand = dimensions.brands.some((brand) => {
      const key = foldText(brand);
      if (queryWords.has(key)) return true;
      return key.split(" ").length > 1 && foldText(query).includes(key);
    });
    if (!filters.brand && documentBrand && !queryMentionsBrand) {
      filters.brand = documentBrand;
      brandSource = "documentos";
    }
    trace = newTrace(env, filters, selected, providerChoice);
    trace.brands = multiBrand ? mentionedBrands : [];
    trace.fallback = [...intentResult.llm.fallback];
    trace.provider = intentResult.llm.provider;
    trace.intent = intent;
    trace.llm_intent = extracted.llm_intent;
    trace.intent_source = extracted.intent_source;
    trace.brand_source = brandSource;
    trace.document_ids = [...new Set(chunks.map((chunk) => chunk.doc_id))];

    const { clean, report } = normalizeSales(selected.rows, {
      bomDetected: selected.bomDetected,
      allowedMonths: new Set(selected.months),
      quarterSplit: selected.quarterSplit,
    });
    // Trimestres o semestres nombrados en la pregunta (T1–T4, S1–S2, cualquier
    // año). Sin mención se usa el corte del dataset.
    const plan = planPeriods(query, selected.months, selected.quarterSplit);
    if (plan.missing.length > 0) {
      const reason =
        `Los datos cargados no incluyen ${plan.missing.join(" ni ")}. ` +
        `Trimestres disponibles: ${plan.available.join(", ") || "ninguno"}.`;
      const response = abstain(trace, [reason], [], intent);
      response.message = reason;
      return response;
    }
    const inWindow = (window: Window) =>
      clean
        .filter((row) => window.months.includes(row.mes))
        .map((row) => ({ ...row, quarter: (row.mes <= window.split ? "T1" : "T2") as Quarter }));
    const baseContext = {
      datasetIds: selected.datasets.map((dataset) => dataset.id),
      seriesRows: clean,
    };
    const mainRows = plan.main ? inWindow(plan.main) : clean;
    const factsContext = plan.main
      ? { ...baseContext, months: plan.main.months, quarterSplit: plan.main.split }
      : { ...baseContext, months: selected.months, quarterSplit: selected.quarterSplit };
    trace.quarter_split = factsContext.quarterSplit;
    const facts = computeFacts(mainRows, report, filters, factsContext);
    const brandFacts = multiBrand
      ? mentionedBrands.map((brand) => computeFacts(mainRows, report, { ...filters, brand }, factsContext))
      : undefined;
    // Preguntas con dos cortes («del semestre y del Q4»): el trimestre nombrado
    // se compara contra el anterior en un segundo conjunto de hechos.
    const quarterFacts = plan.extra
      ? computeFacts(inWindow(plan.extra), report, filters, {
          ...baseContext,
          months: plan.extra.months,
          quarterSplit: plan.extra.split,
        })
      : undefined;
    // Con un filtro secundario, el ranking y las preguntas de confiabilidad se
    // comparan contra la marca completa, no contra ese único corte.
    const wide = filters.region || filters.canal || filters.presentacion
      ? computeFacts(mainRows, report, { ...filters, region: null, canal: null, presentacion: null }, factsContext)
      : undefined;
    const hits = retrieveEvidence(query, chunks, filters);
    const scores = new Map(hits.map((hit) => [hit.chunk.id, hit.score]));

    const generated = await generateAnswer(
      {
        query,
        intent,
        metric: extracted.metric,
        facts,
        wide,
        brands: brandFacts,
        quarterFacts,
        scope: multiBrand ? mentionedBrands.join(" y ") : undefined,
        evidence: hits,
        chunks,
      },
      llm,
    );
    const flaggedHits = hits.filter((hit) => hit.chunk.security_flag);
    const evidence = [
      ...generated.evidence.map((chunk) => toView(chunk, scores.get(chunk.id) ?? 0)),
      ...flaggedHits.map((hit) => toView(hit.chunk, hit.score)),
    ];
    trace.provider = generated.llm.provider;
    trace.model_id = generated.llm.modelId;
    trace.model_digest = generated.llm.digest;
    trace.fallback = [...trace.fallback, ...generated.llm.fallback];
    trace.calc_ids = [...new Set(generated.draft.findings.flatMap((finding) => finding.calc_ids))];
    trace.evidence_ids = evidence.map((item) => item.id);
    trace.dropped_sentences = generated.draft.dropped.length;

    const validation = validateAnswer(generated.draft, facts, hits, chunks, intent);
    if (!validation.ok) return abstain(trace, validation.reasons, evidence, intent);
    generated.draft.security_flags = validation.securityFlags;

    trace.validator_decision = "approved";
    return {
      status: "ok",
      answer: generated.draft,
      message: "Respuesta verificada",
      questions: [],
      reasons: [],
      evidence,
      trace,
    };
  } catch (error) {
    const err = error as Error & { questions?: string[]; attempts?: string[] };
    if (error instanceof AmbiguousQuery) {
      const questions = err.questions ?? [];
      if (error.llm) {
        trace.provider = error.llm.provider;
        trace.model_id = error.llm.modelId;
        trace.model_digest = error.llm.digest;
        trace.fallback = [...error.llm.fallback];
      }
      trace.validator_decision = "clarify";
      trace.reasons = questions;
      return {
        status: "clarify",
        answer: null,
        message: "Necesito una aclaración",
        questions,
        reasons: questions,
        evidence: [],
        trace,
      };
    }
    trace.reasons = [err.message, ...(err.attempts ?? [])];
    return {
      status: "error",
      answer: null,
      message: err.message,
      questions: [],
      reasons: trace.reasons,
      evidence: [],
      trace,
      httpStatus: errorStatus(error),
    };
  }
}

export async function health(env: AssistantEnv) {
  const providers = await createLlm(env).health();
  const anyAvailable = providers.some((provider) => provider.available);
  let datasets: DatasetMeta[];
  let databaseError: string | null = null;
  try {
    datasets = await listDatasets(env);
  } catch (error) {
    databaseError = (error as Error).message;
    datasets = [];
  }
  return {
    status: anyAvailable && !databaseError ? "healthy" : "degraded",
    dataset: {
      csv_sha256: manifest.csv_sha256,
      rows: manifest.csv_rows,
      columns: manifest.csv_columns,
    },
    documents: databaseError ? [] : await listDocuments(env),
    database: {
      status: databaseError ? "error" : "ok",
      message: databaseError,
      datasets: datasets.map((dataset) => ({
        id: dataset.id,
        name: dataset.name,
        rows: dataset.rowCount,
        minMonth: dataset.minMonth,
        maxMonth: dataset.maxMonth,
        months: dataset.months,
      })),
    },
    providers,
    // Proveedor que usa «Automático».
    default_provider: providerOrder(env).find((name) => providers.some((p) => p.provider === name && p.available)) ?? null,
    brands: BRAND_NAMES,
    document_brand: documentSubjectBrand(await loadChunks(env).catch(() => []), BRAND_NAMES),
    prompt_version: PROMPT_VERSION,
  };
}
