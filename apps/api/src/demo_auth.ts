import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { timingSafeEqual } from "hono/utils/buffer";

// Login opcional: se activa cuando existen DEMO_USER y DEMO_PASSWORD.
export type DemoAuthEnv = { DEMO_USER?: string; DEMO_PASSWORD?: string; DB?: D1Database };

const COOKIE = "quala_session";
const SESSION_SECONDS = 12 * 60 * 60;
const PUBLIC_PATHS = new Set(["/login", "/login/", "/login/index.html", "/api/login"]);

const MAX_BODY_BYTES = 1024;
const MAX_USER = 64;
const MAX_PASSWORD = 256;
const WINDOW_SECONDS = 15 * 60;
const MAX_FAILS_PER_IP = 5;
const MAX_FAILS_GLOBAL = 50;

type Creds = { user: string; password: string };

function credentials(env: DemoAuthEnv | undefined): Creds | null {
  return env?.DEMO_USER && env.DEMO_PASSWORD ? { user: env.DEMO_USER, password: env.DEMO_PASSWORD } : null;
}

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// La clave de firma depende de la contraseña: cambiarla invalida las sesiones abiertas.
const signingKey = (creds: Creds) => `session:${creds.user}:${creds.password}`;
const now = () => Math.floor(Date.now() / 1000);

async function sessionToken(creds: Creds): Promise<string> {
  const expires = now() + SESSION_SECONDS;
  return `${expires}.${await hmac(signingKey(creds), String(expires))}`;
}

async function validSession(creds: Creds, token: string | undefined): Promise<boolean> {
  const match = /^(\d{10})\.([0-9a-f]{64})$/.exec(token ?? "");
  if (!match || Number(match[1]) < now()) return false;
  return timingSafeEqual(match[2]!, await hmac(signingKey(creds), match[1]!));
}

// En HTTPS la cookie lleva el prefijo __Host-: solo Secure, Path=/ y sin Domain.
const isHttps = (c: Context) => new URL(c.req.url).protocol === "https:";
const readSession = (c: Context) => (isHttps(c) ? getCookie(c, COOKIE, "host") : getCookie(c, COOKIE));

// Las rutas /api/* ya responden con Cache-Control: no-store (middleware de app.ts).
const deny = (c: Context, status: 400 | 401 | 413 | 415 | 429, message: string) => c.json({ status: "error", message }, status);

export const requireDemoSession: MiddlewareHandler<{ Bindings: DemoAuthEnv }> = async (c, next) => {
  const creds = credentials(c.env);
  const path = c.req.path;
  if (!creds || PUBLIC_PATHS.has(path) || path.startsWith("/_astro/")) return next();
  if (await validSession(creds, readSession(c))) return next();
  if (path.startsWith("/api/")) return deny(c, 401, "Inicia sesión para continuar.");
  return c.redirect("/login", 302);
};

async function count(db: D1Database, sql: string, ...params: unknown[]): Promise<number> {
  const row = await db.prepare(sql).bind(...params).first<{ n: number }>();
  return row?.n ?? 0;
}

export async function login(c: Context<{ Bindings: DemoAuthEnv }>) {
  const creds = credentials(c.env);
  if (!creds) return c.json({ status: "ok" });

  if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return deny(c, 415, "Formato no admitido.");
  }
  const raw = await c.req.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return deny(c, 413, "Solicitud demasiado grande.");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return deny(c, 400, "Datos de ingreso no válidos.");
  }
  const { username, password } = (body ?? {}) as { username?: unknown; password?: unknown };
  if (
    typeof username !== "string" || typeof password !== "string" ||
    username.length === 0 || username.length > MAX_USER ||
    password.length === 0 || password.length > MAX_PASSWORD
  ) {
    return deny(c, 400, "Datos de ingreso no válidos.");
  }

  // Bloqueo por IP y tope global, contra ataques repartidos entre muchas IP.
  const db = c.env?.DB;
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  const since = now() - WINDOW_SECONDS;
  if (db) {
    const [byIp, total] = await Promise.all([
      count(db, "SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?", ip, since),
      count(db, "SELECT COUNT(*) AS n FROM login_attempts WHERE at > ?", since),
    ]);
    if (byIp >= MAX_FAILS_PER_IP || total >= MAX_FAILS_GLOBAL) {
      c.header("Retry-After", String(WINDOW_SECONDS));
      return deny(c, 429, "Demasiados intentos fallidos. Espera 15 minutos y vuelve a intentarlo.");
    }
  }

  // Comparar resúmenes de igual largo evita filtrar la longitud o el contenido por tiempo.
  const ok = await timingSafeEqual(
    await hmac("login", `${username}\n${password}`),
    await hmac("login", `${creds.user}\n${creds.password}`),
  );
  if (!ok) {
    if (db) {
      await db.batch([
        db.prepare("INSERT INTO login_attempts (ip, at) VALUES (?, ?)").bind(ip, now()),
        db.prepare("DELETE FROM login_attempts WHERE at < ?").bind(now() - 24 * 60 * 60),
      ]);
    }
    return deny(c, 401, "Usuario o contraseña incorrectos.");
  }

  if (db) await db.prepare("DELETE FROM login_attempts WHERE ip = ?").bind(ip).run();
  const token = await sessionToken(creds);
  const options = { httpOnly: true, sameSite: "Strict", path: "/", maxAge: SESSION_SECONDS } as const;
  if (isHttps(c)) setCookie(c, COOKIE, token, { ...options, secure: true, prefix: "host" });
  else setCookie(c, COOKIE, token, options);
  return c.json({ status: "ok" });
}

export function logout(c: Context) {
  if (isHttps(c)) deleteCookie(c, COOKIE, { path: "/", secure: true, prefix: "host" });
  else deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ status: "ok" });
}
