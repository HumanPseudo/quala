import { describe, expect, it } from "vitest";
import { AmbiguousQuery } from "../src/domain/errors";
import { extractIntent, reconcileIntent } from "../src/domain/intent";
import type { LlmResult } from "../src/domain/llm";
import {
  intentPromptFor,
  intentSchemaFor,
  MAX_PROMPT_DIMENSIONS,
  MAX_PROMPT_VALUE_CHARS,
} from "../src/prompts/system";

function llmWithBrand(brand: string) {
  return {
    complete: async (): Promise<LlmResult> => ({
      content: JSON.stringify({
        intent: "quantitative",
        brand,
        region: "",
        canal: "",
        presentacion: "",
        metric: "venta_neta_cop",
        ambiguities: [],
      }),
      provider: "local",
      modelId: "stub",
      digest: null,
      fallback: [],
    }),
  };
}

describe("extracción de intención", () => {
  it("acepta una marca canónica del catálogo", async () => {
    const { extracted } = await extractIntent("Ventas de Nativa", llmWithBrand("nativa"));
    expect(extracted.filters.brand).toBe("Nativa");
  });

  it("pide aclaración si la marca no está en el dataset y conserva el modelo que respondió", async () => {
    const error = await extractIntent("Ventas de Otra Marca", llmWithBrand("Otro")).catch((caught) => caught);
    expect(error).toBeInstanceOf(AmbiguousQuery);
    expect((error as AmbiguousQuery).llm).toMatchObject({ provider: "local", modelId: "stub" });
  });

  it("no impone filtro si no se menciona marca", async () => {
    const { extracted } = await extractIntent("¿Cuál región cayó más?", llmWithBrand(""));
    expect(extracted.filters.brand).toBeNull();
  });
});

describe("reconciliación de intención con señales", () => {
  const cases: Array<[string, string, string]> = [
    ["¿Cuál fue la región con mayor caída porcentual en ventas netas de Brío entre T1 y T2 de 2026? Muestra los valores y el cálculo.", "quantitative", "quantitative"],
    ["¿Qué hallazgos de consumidor y observaciones comerciales podrían ayudar a explicar el deterioro de Brío?", "quantitative", "integrated"],
    ["¿Son consistentes las principales conclusiones del reporte comercial con los datos de ventas?", "quantitative", "contrast"],
    ["¿Podemos afirmar que las promociones de la competencia causaron la caída de ventas? ¿Qué evidencia lo sustenta o limita?", "integrated", "reliability"],
    ["¿El informe coincide con lo que muestran las ventas por canal?", "integrated", "contrast"],
    ["¿Cuánto cayeron las unidades en el canal moderno?", "quantitative", "quantitative"],
    ["¿Subieron o bajaron las ventas de Alba en Caribe si las devoluciones se restan?", "reliability", "quantitative"],
    [
      "El reporte afirma que las unidades cayeron -0,74 % y las ventas -8,00 %. ¿Qué hay de cierto?",
      "quantitative",
      "contrast",
    ],
    ["¿Es válido afirmar que el pico de diciembre explica el resultado del trimestre?", "integrated", "reliability"],
    ["El reporte dice que Huella creció porque Familiar subió. ¿Es correcto?", "integrated", "reliability"],
  ];
  it.each(cases)("%s", (query, llmIntent, expected) => {
    expect(reconcileIntent(query, llmIntent as "quantitative").intent).toBe(expected);
  });

  it("respeta al LLM cuando la pregunta no trae señales", () => {
    expect(reconcileIntent("Resume la situación de Brío", "integrated")).toEqual({ intent: "integrated", source: "llm" });
  });
});

describe("preguntas abiertas de diagnóstico", () => {
  it("«¿qué está pasando?» va a la ruta integrada aunque nombre un semestre", () => {
    expect(reconcileIntent("¿Qué está pasando con Brío en el primer semestre de 2026?", "quantitative").intent).toBe("integrated");
    expect(reconcileIntent("¿Qué está pasando con Brío en el primer semestre de 2026?", "integrated").intent).toBe("integrated");
  });

  it("«¿qué dicen los consumidores…?» combina documentos y ventas", () => {
    const q = "¿Qué dicen los consumidores y los puntos de venta sobre Brío, y en qué regiones se refleja en las ventas?";
    expect(reconcileIntent(q, "integrated").intent).toBe("integrated");
    expect(reconcileIntent(q, "quantitative").intent).toBe("integrated");
  });

  it("sin causa ni factor nombrado no se evalúa «el factor mencionado»", () => {
    const q = "¿Qué no sabemos todavía sobre la caída de Brío y qué dato haría falta para comprobarlo?";
    expect(reconcileIntent(q, "reliability").intent).toBe("integrated");
  });

  it("la causalidad explícita se mantiene", () => {
    expect(reconcileIntent("¿Podemos afirmar que las promociones de la competencia causaron la caída?", "reliability").intent).toBe("reliability");
  });

  it("no captura preguntas cuantitativas («¿cómo le fue a Costa?»)", () => {
    expect(reconcileIntent("¿Cómo le fue a Costa en la región Costa? Evita confundir marca y región.", "quantitative").intent).toBe("quantitative");
  });
});

describe("topes del prompt de intención", () => {
  const inflated = {
    brands: Array.from({ length: MAX_PROMPT_DIMENSIONS + 20 }, (_, i) => `M${i}${"x".repeat(400)}`),
    regions: [],
    canales: [],
    presentaciones: [],
  };

  it("no replica un catálogo inflado en el prompt ni en el esquema", () => {
    const prompt = intentPromptFor(inflated);
    const { enum: brands } = intentSchemaFor(inflated).properties.brand;
    expect(prompt).not.toContain(`M${MAX_PROMPT_DIMENSIONS + 19}`);
    expect(prompt.length).toBeLessThan(12_000);
    expect(brands).toHaveLength(MAX_PROMPT_DIMENSIONS + 2);
    expect(brands.every((value) => value.length <= MAX_PROMPT_VALUE_CHARS)).toBe(true);
  });
});
