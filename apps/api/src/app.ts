import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { computeFacts } from "./domain/analytics";
import { ask, health } from "./domain/assistant";
import {
  addDataset,
  deleteDataset,
  listDatasets,
  loadSelectedData,
  normalizeDatasetIds,
  validateUpload,
} from "./domain/datasets";
import { normalizeSales } from "./domain/quality";
import { deriveDimensions } from "./domain/catalog";
import { addDocument, deleteDocument, listDocuments, loadChunks } from "./domain/document_store";
import { DataContractError } from "./domain/errors";
import { retrieveEvidence } from "./domain/evidence";
import { type DemoAuthEnv, login, logout, requireDemoSession } from "./demo_auth";

// ASSETS existe cuando el mismo Worker sirve también la web.
type DemoBindings = DemoAuthEnv & { ASSETS?: { fetch: (request: Request) => Promise<Response> } };

const app = new Hono<{ Bindings: CloudflareBindings & DemoBindings }>();


const DEFAULT_ORIGINS = "http://localhost:4321,http://127.0.0.1:4321";
const DEFAULT_HOSTS = "localhost,127.0.0.1,[::1]";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function csvList(value: string | undefined, fallback: string): string[] {
  return (value ?? fallback)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function allowedOrigins(env: CloudflareBindings | undefined): string[] {
  return csvList(env?.ALLOWED_ORIGIN, DEFAULT_ORIGINS);
}

function allowedHosts(env: CloudflareBindings | undefined): string[] {
  return csvList((env as { ALLOWED_HOSTS?: string } | undefined)?.ALLOWED_HOSTS, DEFAULT_HOSTS);
}

app.use("/api/*", async (c, next) => {
  if (MUTATING_METHODS.has(c.req.method.toUpperCase())) {
    const origin = c.req.header("origin");
    const site = c.req.header("sec-fetch-site");
    const host = (c.req.header("host") ?? "").replace(/:\d+$/, "").toLowerCase();
    const forbidden =
      (origin !== null && origin !== undefined && !allowedOrigins(c.env).includes(origin)) ||
      site === "cross-site" ||
      (host.length > 0 && !allowedHosts(c.env).includes(host));
    if (forbidden) {
      return c.json({ status: "error", message: "Origen u host no permitido" }, 403);
    }
  }
  c.header("X-Frame-Options", "DENY");
  c.header("Content-Security-Policy", "frame-ancestors 'none'");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Cache-Control", "no-store");
  if (new URL(c.req.url).protocol === "https:") c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  await next();
});

app.use(
  "/api/*",
  cors({
    origin: (origin, c) => {
      const allowed = allowedOrigins(c.env);
      return origin ? (allowed.includes(origin) ? origin : "") : allowed[0]!;
    },
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type"],
    // En local la web (:4321) y la API (:8787) son orígenes distintos y la cookie de sesión debe viajar.
    credentials: true,
  }),
);

// Va después de CORS para que el 401 lleve cabeceras CORS y el navegador pueda leerlo.
app.use("*", requireDemoSession);

const AskSchema = z.object({
  query: z.string().min(3, "La pregunta es demasiado corta").max(800),
  dataset_ids: z.array(z.string().min(1)).max(20).optional(),
  document_ids: z.array(z.string().min(1)).max(50).optional(),
  /** Proveedor elegido para esta consulta; "auto" respeta la configuración del servidor. */
  llm_provider: z.enum(["auto", "gemini", "nvidia", "local"]).optional(),
  /** Filtros del turno anterior de la conversación (preguntas de seguimiento). */
  context: z.object({ brand: z.string().max(80).nullable().optional() }).optional(),
});

const CsvUploadSchema = z.object({
  csv: z.string().min(10, "El CSV está vacío").max(1_500_000, "El CSV supera 1.5 MB"),
  name: z.string().max(80).optional(),
  quarter_split: z.string().regex(/^\d{4}-\d{2}$/).optional(),
});

const DocumentSearchSchema = z.object({
  query: z.string().min(3).max(800),
  document_ids: z.array(z.string().min(1)).max(50).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

/**
 * Recorta el periodo de las estadísticas a [desde, hasta]. El corte T1/T2 del
 * dataset se conserva si cae dentro del rango (y no es su último mes); si no,
 * se usa la mitad del rango.
 */
export function monthRange(
  months: string[],
  quarterSplit: string,
  desde: string | null,
  hasta: string | null,
): { months: string[]; quarterSplit: string } {
  if (desde && hasta && desde > hasta) throw new DataContractError("«Desde» no puede ser posterior a «hasta»");
  const kept = months.filter((m) => (!desde || m >= desde) && (!hasta || m <= hasta));
  if (kept.length < 2) throw new DataContractError("Elige al menos dos meses: uno para el período de partida y otro para compararlo");
  const index = kept.indexOf(quarterSplit);
  const split = index >= 0 && index < kept.length - 1
    ? quarterSplit
    : kept[Math.max(0, Math.floor(kept.length / 2) - 1)]!;
  return { months: kept, quarterSplit: split };
}

function queryDatasets(value: string | undefined): string[] {
  return normalizeDatasetIds(value?.split(",").map((id) => id.trim()) ?? []);
}

app.post("/api/login", login);
app.post("/api/logout", logout);

const chain = app
  .get("/", (c) =>
    c.env?.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.json({
      name: "quala-brio-api",
      endpoints: [
        "/api/health",
        "/api/facts",
        "/api/ask",
        "/api/datasets",
        "/api/datasets/validate",
        "/api/documents",
        "/api/documents/search",
      ],
    }),
  )
  .get("/api/health", async (c) => c.json({ ...(await health(c.env)), login: Boolean(c.env?.DEMO_USER && c.env.DEMO_PASSWORD) }))
  .get("/api/documents", async (c) => c.json({ documents: await listDocuments(c.env) }))
  .post("/api/documents", async (c) => {
    try {
      const body = await c.req.parseBody();
      const file = body.file;
      if (!(file instanceof File)) throw new DataContractError("Adjunta el archivo en el campo «file»");
      // Las regiones se toman de todos los datasets: un CSV nuevo con otras
      // regiones permite etiquetar documentos que hablan de ellas.
      const datasets = await listDatasets(c.env);
      const selected = await loadSelectedData(c.env, datasets.map((dataset) => dataset.id));
      const result = await addDocument(c.env, {
        bytes: new Uint8Array(await file.arrayBuffer()),
        filename: file.name,
        name: typeof body.name === "string" ? body.name : undefined,
        source: typeof body.source === "string" ? body.source : "otro",
        regions: deriveDimensions(selected.rows).regions,
      });
      return c.json(result, 201);
    } catch (error) {
      const status = error instanceof DataContractError ? 400 : 500;
      return c.json({ status: "error", message: (error as Error).message }, status);
    }
  })
  .delete("/api/documents/:id", async (c) => {
    const removed = await deleteDocument(c.env, c.req.param("id"));
    return c.json({ removed }, removed ? 200 : 404);
  })
  .post("/api/documents/search", zValidator("json", DocumentSearchSchema), async (c) => {
    const { query, document_ids: documentIds, limit } = c.req.valid("json");
    const hits = retrieveEvidence(query, await loadChunks(c.env, documentIds), {}, limit ?? 8);
    return c.json({ hits: hits.map((hit) => ({ ...hit.chunk, score: hit.score })) });
  })
  .get("/api/datasets", async (c) => c.json({ datasets: await listDatasets(c.env) }))
  .post("/api/datasets/validate", zValidator("json", CsvUploadSchema), async (c) => {
    const { csv, name, quarter_split: split } = c.req.valid("json");
    try {
      return c.json(await validateUpload(c.env, csv, name, split));
    } catch (error) {
      return c.json({ status: "error", message: (error as Error).message }, 400);
    }
  })
  .post("/api/datasets", zValidator("json", CsvUploadSchema), async (c) => {
    const { csv, name, quarter_split: split } = c.req.valid("json");
    const result = await addDataset(c.env, csv, name, split);
    const code = result.status === "created" ? 201 : result.status === "duplicate" ? 409 : 400;
    return c.json(result, code);
  })
  .delete("/api/datasets/:id", async (c) => {
    const removed = await deleteDataset(c.env, c.req.param("id"));
    return c.json({ removed }, removed ? 200 : 404);
  })
  .get("/api/facts", async (c) => {
    const brand = c.req.query("brand") || null;
    const region = c.req.query("region") || null;
    const canal = c.req.query("canal") || null;
    const presentacion = c.req.query("presentacion") || null;
    const desde = c.req.query("desde") || null;
    const hasta = c.req.query("hasta") || null;
    // Último mes del período de partida; si no llega, se usa el corte del dataset.
    const corte = c.req.query("corte") || null;
    try {
      const selected = await loadSelectedData(c.env, queryDatasets(c.req.query("datasets")));
      const { clean, report } = normalizeSales(selected.rows, {
        bomDetected: selected.bomDetected,
        allowedMonths: new Set(selected.months),
        quarterSplit: selected.quarterSplit,
      });
      const range = monthRange(selected.months, corte ?? selected.quarterSplit, desde, hasta);
      const inRange = new Set(range.months);
      const rows = clean
        .filter((row) => inRange.has(row.mes))
        .map((row) => ({ ...row, quarter: row.mes <= range.quarterSplit ? ("T1" as const) : ("T2" as const) }));
      return c.json({
        ...computeFacts(rows, report, { brand, region, canal, presentacion }, {
          datasetIds: selected.datasets.map((dataset) => dataset.id),
          months: range.months,
          quarterSplit: range.quarterSplit,
        }),
        available_months: selected.months,
        // Valores disponibles para los filtros, sin aplicar filtros: salen de los
        // datasets seleccionados para que un CSV propio traiga sus propias opciones.
        dimensions: deriveDimensions(clean),
      });
    } catch (error) {
      return c.json({ status: "error", message: (error as Error).message }, 400);
    }
  })
  .post("/api/ask", zValidator("json", AskSchema), async (c) => {
    const { query, dataset_ids: datasetIds, document_ids: documentIds, llm_provider: llmProvider, context } = c.req.valid("json");
    const result = await ask(query, c.env, datasetIds, documentIds, context, llmProvider);
    console.log(JSON.stringify({ event: "ask", run_id: result.trace.run_id, trace: result.trace }));
    if (result.status !== "error") return c.json(result, 200);
    const { httpStatus, ...body } = result;
    return c.json(body, httpStatus ?? 500);
  });

app.notFound((c) => {
  if (c.env?.ASSETS && !c.req.path.startsWith("/api/")) return c.env.ASSETS.fetch(c.req.raw);
  return c.json({ status: "error", message: "Not found" }, 404);
});
app.onError((err, c) =>
  c.json({ status: "error", message: err.message }, 500),
);

export type AppType = typeof chain;
export default app;
