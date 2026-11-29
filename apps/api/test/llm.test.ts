import { afterEach, describe, expect, it, vi } from "vitest";
import { createLlm, ProviderUnavailableError } from "../src/domain/llm";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function localPayload(content: string) {
  return { choices: [{ message: { content } }] };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("adaptador LLM híbrido", () => {
  it("usa llama.cpp cuando el proveedor local está configurado", async () => {
    const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) =>
      jsonResponse(localPayload('{"answer":"ok"}')),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await createLlm({
      LLM_PROVIDER: "local",
      LLAMA_CPP_URL: "http://127.0.0.1:8080/v1/",
      LLM_MODEL_ID: "qwen2.5-3b-instruct-q4_k_m",
      LLM_MODEL_DIGEST: "sha256:abc",
    }).complete({ system: "s", user: "u" });

    expect(result.provider).toBe("local");
    expect(result.modelId).toBe("qwen2.5-3b-instruct-q4_k_m");
    expect(result.digest).toBe("sha256:abc");
    expect(result.fallback).toEqual([]);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("http://127.0.0.1:8080/v1/chat/completions");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.cache_prompt).toBe(true);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(body.reasoning_effort).toBe("none");
  });

  it("envía el esquema JSON y respeta LLM_TIMEOUT_MS", async () => {
    const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) =>
      jsonResponse(localPayload('{"answer":"ok"}')),
    );
    vi.stubGlobal("fetch", fetchMock);

    const schema = { type: "object", required: ["answer"] };
    await createLlm({
      LLM_PROVIDER: "local",
      LLAMA_CPP_URL: "http://127.0.0.1:8080/v1",
      LLM_TIMEOUT_MS: "5000",
    }).complete({ system: "s", user: "u", jsonSchema: schema });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(String(init.body)) as {
      response_format: { type: string; schema?: unknown };
    };
    expect(body.response_format).toEqual({ type: "json_object", schema });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("usa NVIDIA con Bearer y el esquema JSON como response_format", async () => {
    const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) => jsonResponse(localPayload('{"answer":"ok"}')));
    vi.stubGlobal("fetch", fetchMock);
    const schema = { type: "object", properties: { answer: { type: "string" } } };

    const result = await createLlm({ NVIDIA_API_KEY: "nvapi-test" }, "nvidia")
      .complete({ system: "s", user: "u", jsonSchema: schema });

    expect(result).toMatchObject({ provider: "nvidia", modelId: "minimaxai/minimax-m3.1-flash", content: '{"answer":"ok"}' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer nvapi-test");
    const body = JSON.parse(String(init.body)) as { response_format: unknown };
    expect(body.response_format).toEqual({ type: "json_schema", json_schema: { name: "respuesta", schema } });
  });

  it("en auto intenta NVIDIA cuando hay clave y cae al local si falla", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "down" }, 500))
      .mockResolvedValueOnce(jsonResponse(localPayload('{"answer":"local"}')));
    vi.stubGlobal("fetch", fetchMock);

    const result = await createLlm({ NVIDIA_API_KEY: "nvapi-test", LLAMA_CPP_URL: "http://127.0.0.1:8080/v1" })
      .complete({ system: "s", user: "u" });

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("integrate.api.nvidia.com");
    expect(result.provider).toBe("local");
    expect(result.fallback).toEqual(["nvidia: NVIDIA respondió 500"]);
  });

  it("reintenta una vez si Gemini responde 503", async () => {
    const geminiPayload = { candidates: [{ content: { parts: [{ text: '{"answer":"ok"}' }] } }] };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "overloaded" }, 503))
      .mockResolvedValueOnce(jsonResponse(geminiPayload));
    vi.stubGlobal("fetch", fetchMock);

    const result = await createLlm({ GOOGLE_API_KEY: "test-key" }, "gemini")
      .complete({ system: "s", user: "u" });

    expect(result.provider).toBe("gemini");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("respeta la elección por consulta: gemini no cae al local y local no usa la key", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: "quota" }, 429));
    vi.stubGlobal("fetch", fetchMock);
    const env = {
      LLM_PROVIDER: "gemini",
      LLAMA_CPP_URL: "http://127.0.0.1:8080/v1",
      GOOGLE_API_KEY: "test-key",
    };

    await expect(createLlm(env, "gemini").complete({ system: "s", user: "u" }))
      .rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(jsonResponse(localPayload('{"answer":"local"}')));
    const local = await createLlm(env, "local").complete({ system: "s", user: "u" });
    expect(local.provider).toBe("local");
    expect(fetchMock.mock.calls[1]?.[0]).toContain("127.0.0.1:8080");
    expect(((fetchMock.mock.calls[1]?.[1]?.headers ?? {}) as Record<string, string>)["x-goog-api-key"])
      .toBeUndefined();
  });

  it("en auto prioriza Gemini con API key y cae a llama.cpp si falla", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: "quota" }, 429))
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: '{"answer":"local"}' } }] }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await createLlm({
      LLM_PROVIDER: "auto",
      LLAMA_CPP_URL: "http://127.0.0.1:8080/v1",
      GOOGLE_API_KEY: "test-key",
      GEMINI_MODEL_ID: "gemini-3.5-flash-lite",
    }).complete({ system: "s", user: "u", jsonSchema: { type: "object" } });

    expect(result.provider).toBe("local");
    expect(result.fallback[0]).toMatch(/gemini: Gemini respondió 429/);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("generativelanguage.googleapis.com");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("test-key");
    const body = JSON.parse(String(init.body)) as { generationConfig: Record<string, unknown> };
    expect(body.generationConfig.responseJsonSchema).toEqual({ type: "object" });
  });

  it("falla con detalles si no hay ningún proveedor disponible", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: "down" }, 500));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createLlm({
        LLM_PROVIDER: "local",
        LLAMA_CPP_URL: "http://127.0.0.1:8080/v1",
      }).complete({ system: "s", user: "u" }),
    ).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  it("informa salud de los tres proveedores sin filtrar las keys", async () => {
    const fetchMock = vi.fn(async () => jsonResponse([{ id: "qwen" }]));
    vi.stubGlobal("fetch", fetchMock);

    const health = await createLlm({
      LLAMA_CPP_URL: "http://127.0.0.1:8080/v1",
      GOOGLE_API_KEY: "test-key",
      NVIDIA_API_KEY: "nvapi-secret",
    }).health();

    expect(health).toMatchObject([
      { provider: "local", available: true },
      { provider: "gemini", available: true },
      { provider: "nvidia", available: true },
    ]);
    expect(JSON.stringify(health)).not.toContain("test-key");
    expect(JSON.stringify(health)).not.toContain("nvapi-secret");
  });
});

describe("salud de Gemini", () => {
  it("marca Gemini como no disponible si Google rechaza la clave", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) =>
      String(url).includes("generativelanguage") ? jsonResponse({ error: "bad key" }, 400) : jsonResponse([{ id: "qwen" }])));
    const health = await createLlm({ LLAMA_CPP_URL: "http://127.0.0.1:8080/v1", GOOGLE_API_KEY: "mala" }).health();
    expect(health[1]).toMatchObject({ provider: "gemini", available: false, detail: "La clave de Gemini no es válida" });
    vi.unstubAllGlobals();
  });
});
