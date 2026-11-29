export type LlmProviderName = "local" | "gemini" | "nvidia";
/** Elección explícita del usuario para una consulta; "auto" usa la configuración del servidor. */
export type LlmProviderChoice = "auto" | LlmProviderName;

export interface LlmEnv {
  LLM_PROVIDER?: string;
  LLAMA_CPP_URL?: string;
  LLM_MODEL_ID?: string;
  LLM_MODEL_DIGEST?: string;
  GOOGLE_API_KEY?: string;
  GEMINI_MODEL_ID?: string;
  NVIDIA_API_KEY?: string;
  NVIDIA_MODEL_ID?: string;
  NVIDIA_BASE_URL?: string;
  LLM_TIMEOUT_MS?: string | number;
}

const DEFAULT_NVIDIA_MODEL = "minimaxai/minimax-m3.1-flash";
const DEFAULT_NVIDIA_URL = "https://integrate.api.nvidia.com/v1";

export interface LlmRequest {
  system: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
  jsonSchema?: Record<string, unknown>;
  timeoutMs?: number;
}

const DEFAULT_LLM_TIMEOUT_MS = 360_000;

function timeoutFor(env: LlmEnv, request: LlmRequest): number {
  if (request.timeoutMs && request.timeoutMs > 0) return request.timeoutMs;
  const configured = Number(env.LLM_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_LLM_TIMEOUT_MS;
}

export interface LlmResult {
  content: string;
  provider: LlmProviderName;
  modelId: string;
  digest: string | null;
  fallback: string[];
}

export interface ProviderHealth {
  provider: LlmProviderName;
  available: boolean;
  detail: string;
}

export class ProviderUnavailableError extends Error {
  readonly attempts: string[];

  constructor(message: string, attempts: string[] = []) {
    super(message);
    this.name = "ProviderUnavailableError";
    this.attempts = attempts;
  }
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

async function completeLocal(
  env: LlmEnv,
  request: LlmRequest,
): Promise<LlmResult> {
  if (!env.LLAMA_CPP_URL) {
    throw new Error("LLAMA_CPP_URL no está configurada");
  }
  const response = await fetch(`${normalizeBaseUrl(env.LLAMA_CPP_URL)}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutFor(env, request)),
    body: JSON.stringify({
      model: env.LLM_MODEL_ID ?? "local-model",
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.user },
      ],
      temperature: request.temperature ?? 0,
      max_tokens: request.maxTokens ?? 1024,
      // llama.cpp aplica el esquema en el sampler; la validación Zod sigue siendo obligatoria.
      response_format: request.jsonSchema
        ? { type: "json_object", schema: request.jsonSchema }
        : { type: "json_object" },
      // El prefijo system/facts se reutiliza entre consultas (prompt caching).
      cache_prompt: true,
      chat_template_kwargs: { enable_thinking: false },
      reasoning_effort: "none",
    }),
  });

  if (!response.ok) {
    throw new Error(`llama.cpp respondió ${response.status}`);
  }
  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = payload.choices?.[0]?.message?.content;
  if (!content) throw new Error("llama.cpp devolvió una respuesta vacía");

  return {
    content,
    provider: "local",
    modelId: env.LLM_MODEL_ID ?? "local-model",
    digest: env.LLM_MODEL_DIGEST ?? null,
    fallback: [],
  };
}

async function completeGemini(
  env: LlmEnv,
  request: LlmRequest,
): Promise<LlmResult> {
  if (!env.GOOGLE_API_KEY) {
    throw new Error("GOOGLE_API_KEY no está configurada");
  }
  const modelId = env.GEMINI_MODEL_ID ?? "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`;
  const init: RequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": env.GOOGLE_API_KEY,
    },
    signal: AbortSignal.timeout(timeoutFor(env, request)),
    body: JSON.stringify({
      system_instruction: { parts: [{ text: request.system }] },
      contents: [{ role: "user", parts: [{ text: request.user }] }],
      generationConfig: {
        temperature: request.temperature ?? 0,
        maxOutputTokens: request.maxTokens ?? 2048,
        responseMimeType: "application/json",
        // Misma gramática que en llama.cpp: enums de IDs incluidos.
        ...(request.jsonSchema ? { responseJsonSchema: request.jsonSchema } : {}),
      },
    }),
  };

  // Un 503 de Gemini suele ser transitorio: se reintenta una vez antes de
  // rendirse, para que una elección explícita de la llave no parezca un fallo
  // de configuración.
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(url, init);
    if (!response.ok) {
      if (response.status === 503 && attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        continue;
      }
      throw new Error(`Gemini respondió ${response.status}`);
    }
    const payload = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const content = (payload.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();
    if (!content) throw new Error("Gemini devolvió una respuesta vacía");

    return {
      content,
      provider: "gemini",
      modelId,
      digest: null,
      fallback: [],
    };
  }
  throw new Error("Gemini respondió 503");
}

// API compatible con OpenAI; la salida se restringe con el mismo esquema JSON.
async function completeNvidia(env: LlmEnv, request: LlmRequest): Promise<LlmResult> {
  if (!env.NVIDIA_API_KEY) {
    throw new Error("NVIDIA_API_KEY no está configurada");
  }
  const modelId = env.NVIDIA_MODEL_ID ?? DEFAULT_NVIDIA_MODEL;
  const response = await fetch(`${normalizeBaseUrl(env.NVIDIA_BASE_URL ?? DEFAULT_NVIDIA_URL)}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.NVIDIA_API_KEY}` },
    signal: AbortSignal.timeout(timeoutFor(env, request)),
    body: JSON.stringify({
      model: modelId,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.user },
      ],
      temperature: request.temperature ?? 0,
      max_tokens: request.maxTokens ?? 2048,
      response_format: request.jsonSchema
        ? { type: "json_schema", json_schema: { name: "respuesta", schema: request.jsonSchema } }
        : { type: "json_object" },
    }),
  });
  if (!response.ok) {
    throw new Error(`NVIDIA respondió ${response.status}`);
  }
  const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string | null } }> };
  const content = payload.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error("NVIDIA devolvió una respuesta vacía");
  return { content, provider: "nvidia", modelId, digest: null, fallback: [] };
}

/** Modelo de cada proveedor, para la traza aunque la llamada falle. */
export function modelIdFor(env: LlmEnv, provider: string): string {
  if (provider === "nvidia") return env.NVIDIA_MODEL_ID ?? DEFAULT_NVIDIA_MODEL;
  if (provider === "gemini") return env.GEMINI_MODEL_ID ?? "gemini-3.5-flash-lite";
  return env.LLM_MODEL_ID ?? "unknown";
}

export function providerOrder(env: LlmEnv, choice: LlmProviderChoice = "auto"): LlmProviderName[] {
  const requested = choice === "auto" ? (env.LLM_PROVIDER ?? "auto").toLowerCase() : choice;
  if (requested === "local") return ["local"];
  if (requested === "gemini") return ["gemini"];
  if (requested === "nvidia") return ["nvidia"];
  // auto: primero los proveedores con clave y al final el modelo local.
  const order: LlmProviderName[] = [];
  if (env.GOOGLE_API_KEY) order.push("gemini");
  if (env.NVIDIA_API_KEY) order.push("nvidia");
  order.push("local");
  return order;
}

export function createLlm(env: LlmEnv, choice: LlmProviderChoice = "auto") {
  const order = providerOrder(env, choice);
  return {
    async complete(request: LlmRequest): Promise<LlmResult> {
      const attempts: string[] = [];
      for (const provider of order) {
        try {
          const result =
            provider === "local"
              ? await completeLocal(env, request)
              : provider === "nvidia"
                ? await completeNvidia(env, request)
                : await completeGemini(env, request);
          return { ...result, fallback: attempts };
        } catch (error) {
          attempts.push(`${provider}: ${(error as Error).message}`);
        }
      }
      const detail = attempts.join("; ");
      throw new ProviderUnavailableError(
        choice === "gemini"
          ? `Gemini no respondió. ${detail}`
          : choice === "nvidia"
            ? `NVIDIA no respondió. ${detail}`
            : choice === "local"
            ? `El modelo local no respondió. ${detail}`
            : `No hay proveedor de LLM disponible. ${detail}`,
        attempts,
      );
    },

    async health(): Promise<ProviderHealth[]> {
      const health: ProviderHealth[] = [];
      if (env.LLAMA_CPP_URL) {
        try {
          const response = await fetch(`${normalizeBaseUrl(env.LLAMA_CPP_URL)}/models`, {
            signal: AbortSignal.timeout(5_000),
          });
          health.push({
            provider: "local",
            available: response.ok,
            detail: response.ok ? "llama.cpp responde" : `HTTP ${response.status}`,
          });
        } catch (error) {
          health.push({
            provider: "local",
            available: false,
            detail: (error as Error).message,
          });
        }
      } else {
        health.push({ provider: "local", available: false, detail: "LLAMA_CPP_URL ausente" });
      }

      if (!env.GOOGLE_API_KEY) {
        health.push({ provider: "gemini", available: false, detail: "GOOGLE_API_KEY ausente" });
      } else {
        // Consulta liviana (metadatos del modelo): confirma que la clave es válida.
        const modelId = env.GEMINI_MODEL_ID ?? "gemini-3.5-flash-lite";
        try {
          const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}`,
            { headers: { "x-goog-api-key": env.GOOGLE_API_KEY }, signal: AbortSignal.timeout(5_000) },
          );
          health.push({
            provider: "gemini",
            available: response.ok,
            detail: response.ok
              ? `${modelId} responde`
              : response.status === 400 || response.status === 401 || response.status === 403
                ? "La clave de Gemini no es válida"
                : `Gemini respondió ${response.status}`,
          });
        } catch (error) {
          health.push({ provider: "gemini", available: false, detail: (error as Error).message });
        }
      }
      if (!env.NVIDIA_API_KEY) {
        health.push({ provider: "nvidia", available: false, detail: "NVIDIA_API_KEY ausente" });
      } else {
        const modelId = env.NVIDIA_MODEL_ID ?? DEFAULT_NVIDIA_MODEL;
        try {
          const response = await fetch(`${normalizeBaseUrl(env.NVIDIA_BASE_URL ?? DEFAULT_NVIDIA_URL)}/models`, {
            headers: { Authorization: `Bearer ${env.NVIDIA_API_KEY}` },
            signal: AbortSignal.timeout(5_000),
          });
          health.push({
            provider: "nvidia",
            available: response.ok,
            detail: response.ok
              ? `${modelId} disponible`
              : response.status === 401 || response.status === 403
                ? "La clave de NVIDIA no es válida"
                : `NVIDIA respondió ${response.status}`,
          });
        } catch (error) {
          health.push({ provider: "nvidia", available: false, detail: (error as Error).message });
        }
      }
      return health;
    },
  };
}
