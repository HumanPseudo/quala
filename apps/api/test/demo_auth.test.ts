import { describe, expect, it } from "vitest";
import app from "../src/app";

// D1 mínima en memoria: solo lo que usa el límite de intentos de login.
function fakeDb() {
  const attempts: { ip: string; at: number }[] = [];
  const statement = (sql: string, params: unknown[] = []) => ({
    bind: (...next: unknown[]) => statement(sql, next),
    async first() {
      const since = Number(params.at(-1));
      const rows = sql.includes("ip = ?") ? attempts.filter((a) => a.ip === params[0] && a.at > since) : attempts.filter((a) => a.at > since);
      return { n: rows.length };
    },
    async run() {
      if (sql.startsWith("INSERT")) attempts.push({ ip: String(params[0]), at: Number(params[1]) });
      else if (sql.includes("WHERE ip = ?")) attempts.splice(0, attempts.length, ...attempts.filter((a) => a.ip !== params[0]));
      else if (sql.includes("WHERE at < ?")) attempts.splice(0, attempts.length, ...attempts.filter((a) => a.at >= Number(params[0])));
      return {};
    },
  });
  return {
    attempts,
    prepare: (sql: string) => statement(sql),
    batch: async (list: { run: () => Promise<unknown> }[]) => Promise.all(list.map((s) => s.run())),
  };
}

const makeEnv = (db?: ReturnType<typeof fakeDb>) =>
  ({ DEMO_USER: "demo", DEMO_PASSWORD: "secreto", DB: db }) as unknown as CloudflareBindings;
const env = makeEnv();

const loginWith = (body: unknown, e = env, headers: Record<string, string> = {}, url = "/api/login") =>
  app.request(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }, e);

describe("login de la demo", () => {
  it("sin credenciales configuradas no pide login", async () => {
    const res = await app.request("/api/health", {}, {} as CloudflareBindings);
    expect(res.status).not.toBe(401);
  });

  it("sin sesión, la API responde 401 y las páginas redirigen a /login", async () => {
    expect((await app.request("/api/health", {}, env)).status).toBe(401);
    const page = await app.request("/", {}, env);
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toBe("/login");
  });

  it("la página de login es pública", async () => {
    expect((await app.request("/login", {}, env)).status).not.toBe(302);
  });

  it("rechaza usuario o contraseña incorrectos sin dar sesión", async () => {
    const res = await loginWith({ username: "demo", password: "otra" });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("con el login correcto entrega una cookie que abre la API", async () => {
    const res = await loginWith({ username: "demo", password: "secreto" });
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/quala_session=\d+\.[0-9a-f]{64}/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    const session = cookie.split(";")[0]!;
    expect((await app.request("/api/health", { headers: { Cookie: session } }, env)).status).toBe(200);
  });

  it("en HTTPS la cookie usa el prefijo __Host- y Secure", async () => {
    const res = await loginWith({ username: "demo", password: "secreto" }, env, {}, "https://localhost/api/login");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^__Host-quala_session=/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it("una cookie alterada, vencida o mal formada no abre la API", async () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    for (const value of [`${future}.${"0".repeat(64)}`, `1000000000.${"a".repeat(64)}`, "basura", `${future}.xyz`]) {
      const res = await app.request("/api/health", { headers: { Cookie: `quala_session=${value}` } }, env);
      expect(res.status).toBe(401);
    }
  });

  it("valida los campos: tipos, vacíos, largos, JSON y content-type", async () => {
    expect((await loginWith({ username: ["demo"], password: "secreto" })).status).toBe(400);
    expect((await loginWith({ username: "demo", password: { $ne: "" } })).status).toBe(400);
    expect((await loginWith({ username: "", password: "secreto" })).status).toBe(400);
    expect((await loginWith({ username: "demo", password: "x".repeat(257) })).status).toBe(400);
    expect((await loginWith("{no es json")).status).toBe(400);
    expect((await loginWith({ username: "demo", password: "x".repeat(2000) })).status).toBe(413);
    const form = await app.request("/api/login", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "username=demo&password=secreto" }, env);
    expect(form.status).toBe(415);
  });

  it("rechaza el login desde otro origen", async () => {
    const res = await loginWith({ username: "demo", password: "secreto" }, env, { Origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("bloquea una IP tras 5 intentos fallidos, incluso con la clave correcta", async () => {
    const db = fakeDb();
    const e = makeEnv(db);
    const ip = { "cf-connecting-ip": "203.0.113.7" };
    for (let i = 0; i < 5; i++) expect((await loginWith({ username: "demo", password: `mala${i}` }, e, ip)).status).toBe(401);
    const blocked = await loginWith({ username: "demo", password: "secreto" }, e, ip);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("900");
    // Otra IP sigue pudiendo entrar.
    expect((await loginWith({ username: "demo", password: "secreto" }, e, { "cf-connecting-ip": "198.51.100.1" })).status).toBe(200);
  });

  it("un login correcto limpia los fallos previos de esa IP", async () => {
    const db = fakeDb();
    const e = makeEnv(db);
    const ip = { "cf-connecting-ip": "203.0.113.8" };
    for (let i = 0; i < 3; i++) await loginWith({ username: "demo", password: "mala" }, e, ip);
    expect((await loginWith({ username: "demo", password: "secreto" }, e, ip)).status).toBe(200);
    expect(db.attempts.filter((a) => a.ip === "203.0.113.8")).toHaveLength(0);
  });

  it("aplica un tope global contra ataques repartidos entre muchas IP", async () => {
    const db = fakeDb();
    const e = makeEnv(db);
    for (let i = 0; i < 50; i++) await loginWith({ username: "demo", password: "mala" }, e, { "cf-connecting-ip": `10.0.0.${i}` });
    expect((await loginWith({ username: "demo", password: "secreto" }, e, { "cf-connecting-ip": "10.0.1.1" })).status).toBe(429);
  });
});
