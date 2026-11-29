import { z } from "zod";
import { AmbiguousQuery } from "./errors";
import { parseJsonObject } from "./json";
import type { LlmRequest, LlmResult } from "./llm";
import { intentPromptFor, intentSchemaFor } from "../prompts/system";
import type { AnalyticsFilters } from "./analytics";
import { BASE_DIMENSIONS, type Dimensions } from "./catalog";
import { detectFactor } from "./claims";
import { canonicalKey, foldText } from "./text";

const IntentSchema = z.object({
  intent: z.enum(["quantitative", "integrated", "contrast", "reliability", "insufficient"]),
  brand: z.string().nullable().optional(),
  region: z.string().nullable().optional(),
  canal: z.string().nullable().optional(),
  presentacion: z.string().nullable().optional(),
  metric: z.enum(["venta_neta_cop", "unidades"]).optional(),
  ambiguities: z.array(z.string()).optional(),
});

type IntentName = z.infer<typeof IntentSchema>["intent"];

export type ExtractedIntent = {
  intent: IntentName;
  llm_intent: IntentName;
  intent_source: "llm" | "reglas";
  filters: AnalyticsFilters;
  metric: "venta_neta_cop" | "unidades";
};

/** Señales por tipo de pregunta, en orden de prioridad. */
const INTENT_CUES: Array<[IntentName, RegExp]> = [
  [
    "reliability",
    /\bcaus\w*|\bporque\b|podemos afirmar|se puede afirmar|puede afirmarse|es posible afirmar|es v[aá]lido afirmar|se puede decir|atribu\w*|(evidencia|datos) (lo )?(sustenta|respalda|limita)|es culpa/i,
  ],
  [
    "contrast",
    /consisten\w*|coincid\w*|contradic\w*|contrast\w*|concuerd\w*|corrobor\w*|respald\w*|afirma(n)?\s+que|qu[eé] hay de cierto|lectura correcta|\bes (correcto|falso|verdad)\b|confirma(n)? (los|el) (datos|reporte)|valid\w* (el|la|las|los) (reporte|conclusi)/i,
  ],
  [
    "integrated",
    /hallazgo\w*|explica(r|n|ci[oó]n)?\b|factor\w*|por qu[eé]|razon\w*|observacion\w*|consumidor\w*|cualitativ\w*|investigaci[oó]n/i,
  ],
  // Preguntas abiertas de diagnóstico: piden el cuadro completo (cifras,
  // documentos, hipótesis y lo que falta), que es la ruta integrada.
  [
    "integrated",
    /qu[eé] (est[aá]|ha estado) pasando|qu[eé] (pasa|ha pasado|sucede|ocurre) con|panorama|diagn[oó]stico|situaci[oó]n (de|actual)|qu[eé] (dicen|opinan|perciben)|percepci[oó]n|qu[eé] no sabemos|qu[eé] (nos )?falta (saber|por saber)|qu[eé] (datos?|informaci[oó]n|evidencia) (falta|har[ií]a(n)? falta|necesit\w*)/i,
  ],
  [
    "quantitative",
    /cu[aá]nt\w*|cu[aá]l fue|porcentaje|variaci[oó]n|ranking|mayor ca[ií]da|peor región|menor|calcul\w*|valores|compar\w*|ventas|\bunidades\b|devoluciones|dinero|trimestre|semestre|\bT[12]\b|subier\w*|bajaron|baj[oó]|creci[oó]|cay[oó]/i,
  ],
];

export function cueIntents(query: string): IntentName[] {
  return [...new Set(INTENT_CUES.filter(([, cue]) => cue.test(query)).map(([intent]) => intent))];
}

/**
 * El LLM decide, salvo que elija una clase sin ninguna señal en la pregunta
 * mientras otra sí la tiene: entonces gana la clase con señal de mayor
 * prioridad. Una señal causal o de contraste prevalece sobre una lectura
 * cuantitativa genérica. Ambas decisiones quedan en la traza.
 */
export function reconcileIntent(
  query: string,
  llmIntent: IntentName,
): { intent: IntentName; source: "llm" | "reglas" } {
  const decided = reconcileCues(query, llmIntent);
  // Un juicio causal necesita una causa: si la pregunta no la pide ni nombra un
  // factor («¿qué no sabemos de la caída?»), se responde con el cuadro integrado
  // en vez de evaluar «el factor mencionado».
  if (decided.intent === "reliability" && !cueIntents(query).includes("reliability") && !detectFactor(query)) {
    return { intent: "integrated", source: "reglas" };
  }
  return decided;
}

function reconcileCues(
  query: string,
  llmIntent: IntentName,
): { intent: IntentName; source: "llm" | "reglas" } {
  const cues = cueIntents(query);
  const top = cues[0];
  if (!top) return { intent: llmIntent, source: "llm" };
  if (!cues.includes(llmIntent)) return { intent: top, source: "reglas" };
  // Una pregunta que pide validar una causa gana sobre la lectura explicativa:
  // «¿es válido afirmar que X explica Y?» no pide hipótesis, pide juicio.
  if ((top === "reliability" || top === "contrast") && llmIntent !== top && cues.indexOf(top) < cues.indexOf(llmIntent)) {
    return { intent: top, source: "reglas" };
  }
  if (llmIntent === "quantitative" && (top === "reliability" || top === "contrast" || top === "integrated")) {
    return { intent: top, source: "reglas" };
  }
  // «¿Es correcto?», «¿qué hay de cierto?» y una cifra citada piden contraste,
  // aunque el modelo haya decidido "quantitative" por los números.
  if (
    llmIntent === "quantitative" &&
    top === "quantitative" &&
    /\bes (correcto|falso|cierto|verdad)\b|qu[eé] hay de cierto|lectura correcta/i.test(query) &&
    /\d+(?:[.,]\d+)?\s*%/i.test(query)
  ) {
    return { intent: "contrast", source: "reglas" };
  }
  return { intent: llmIntent, source: "llm" };
}


function normalize(value: unknown, allowed: string[]): string | null {
  if (typeof value !== "string") return null;
  const cleaned = foldText(value);
  const match = allowed.find((item) => canonicalKey(item) === cleaned || foldText(item) === cleaned);
  if (match) return match;
  // Alias del lenguaje de negocio: «Los Llanos» y «Ecommerce» no están en el catálogo.
  return allowed.find((item) => canonicalKey(item) === canonicalKey(value)) ?? null;
}

export async function extractIntent(
  query: string,
  llm: { complete: (request: LlmRequest) => Promise<LlmResult> },
  dims: Dimensions = BASE_DIMENSIONS,
): Promise<{ extracted: ExtractedIntent; llm: LlmResult }> {
  const llmResult = await llm.complete({
    system: intentPromptFor(dims),
    user: `<QUERY>\n${query}\n</QUERY>`,
    temperature: 0,
    maxTokens: 160,
    jsonSchema: intentSchemaFor(dims) as unknown as Record<string, unknown>,
  });

  const parsed = IntentSchema.safeParse(parseJsonObject(llmResult.content));
  if (!parsed.success) {
    throw new AmbiguousQuery(["No pude interpretar la pregunta. Reformúlala con región o métrica concreta."], llmResult);
  }

  const raw = parsed.data;
  // Decisión determinista: el campo `ambiguities` del modelo se ignora.
  // El modelo tiende a repetir la pregunta como "aclaración"; eso bloquearía
  // consultas válidas. La ambigüedad real se detecta abajo con valores permitidos.
  // Sin marca explícita no se impone ningún filtro: se analizan todas.
  const brand = normalize(raw.brand, dims.brands);
  const region = normalize(raw.region, dims.regions);
  const canal = normalize(raw.canal, dims.canales);
  const presentacion = normalize(raw.presentacion, dims.presentaciones);

  const ambiguities: string[] = [];
  if (raw.brand && !brand) {
    ambiguities.push("La marca mencionada no está en el dataset; no puedo analizarla.");
  }
  if ((raw.region && !region) || (raw.canal && !canal) || (raw.presentacion && !presentacion)) {
    ambiguities.push("Hay un filtro que no corresponde a los valores del dataset.");
  }
  if (ambiguities.length > 0) throw new AmbiguousQuery(ambiguities, llmResult);

  const reconciled = reconcileIntent(query, raw.intent);
  return {
    extracted: {
      intent: reconciled.intent,
      llm_intent: raw.intent,
      intent_source: reconciled.source,
      filters: {
        brand,
        region,
        canal,
        presentacion,
      },
      metric: /\bunidades\b|volumen f[ií]sico/i.test(query) ? "unidades" : (raw.metric ?? "venta_neta_cop"),
    },
    llm: llmResult,
  };
}
