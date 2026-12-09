import { Hono, type Context } from "hono";
import {
  CLASSIFY_PROMPT,
  GENERATE_PROMPT,
  MAX_BYTES,
  RANK_SQL,
  dayKey,
  eligible,
  findImage,
  parseScores,
  sniffImage,
} from "./core";

type Env = {
  DB: D1Database;
  PHOTOS: R2Bucket;
  AI: Ai;
  ASSETS: Fetcher;
  UPLOAD_LIMIT: RateLimit;
  PIX_LIMIT: RateLimit;
  DAILY_GEN_CAP: string;
  DAILY_UPLOAD_CAP: string;
  GEN_PER_CRON: string;
  CLASSIFY_MODEL: string;
  IMAGE_MODEL: string;
  ADMIN_TOKEN?: string;
  OPENROUTER_API_KEY?: string;
  ABACATEPAY_API_KEY?: string;
};
type C = Context<{ Bindings: Env }>;

const app = new Hono<{ Bindings: Env }>();

// ---------- helpers ----------

const ip = (c: C) => c.req.header("cf-connecting-ip") ?? "0.0.0.0";

async function ipHash(addr: string) {
  // Salted with the day: we can rate-limit and spot abuse, never track a person across days.
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${dayKey()}:${addr}`));
  return [...new Uint8Array(d).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** POST APIs are for our own page only. Cheap filter, not a security boundary. */
function sameOrigin(c: C) {
  const o = c.req.header("origin");
  if (!o) return false;
  try {
    return new URL(o).host === new URL(c.req.url).host;
  } catch {
    return false;
  }
}

/** Atomically take one unit of a daily budget. false = budget spent, do nothing. */
async function take(env: Env, name: string, cap: number): Promise<boolean> {
  if (cap <= 0) return false;
  const row = await env.DB.prepare(
    "INSERT INTO counters (k, n) VALUES (?1, 1) ON CONFLICT(k) DO UPDATE SET n = n + 1 WHERE n < ?2 RETURNING n",
  )
    .bind(`${name}:${dayKey()}`, cap)
    .first<{ n: number }>();
  return !!row;
}

async function used(env: Env, name: string) {
  const r = await env.DB.prepare("SELECT n FROM counters WHERE k = ?").bind(`${name}:${dayKey()}`).first<{ n: number }>();
  return r?.n ?? 0;
}

const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");

async function isAdmin(c: C) {
  const want = c.env.ADMIN_TOKEN;
  const got = (c.req.header("authorization") ?? "").replace(/^Bearer /, "");
  if (!want || got.length !== want.length) return false;
  const e = new TextEncoder();
  return crypto.subtle.timingSafeEqual(e.encode(got), e.encode(want));
}

// ---------- AI ----------

async function classify(env: Env, id: string) {
  const row = await env.DB.prepare("SELECT r2_key, mime FROM photos WHERE id = ?").bind(id).first<{ r2_key: string; mime: string }>();
  if (!row) return;
  try {
    const obj = await env.PHOTOS.get(row.r2_key);
    if (!obj) throw new Error("original missing");
    const url = `data:${row.mime};base64,${b64(await obj.arrayBuffer())}`;
    const out = (await env.AI.run(env.CLASSIFY_MODEL as any, {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: CLASSIFY_PROMPT },
            { type: "image_url", image_url: { url } },
          ],
        },
      ],
      max_tokens: 300,
      temperature: 0,
    } as any)) as { response?: unknown };
    const s = parseScores(out?.response);
    if (!s) throw new Error(`unparseable: ${JSON.stringify(out?.response).slice(0, 200)}`);
    await env.DB.prepare(
      `UPDATE photos SET status = ?, is_rio = ?, ok = ?, score_wires = ?, score_chaos = ?, score_beauty = ?, caption = ?, error = NULL WHERE id = ?`,
    )
      .bind(eligible(s) ? "classified" : "rejected", +s.is_rio, +s.ok, s.wires, s.chaos, s.beauty, s.caption, id)
      .run();
  } catch (e) {
    // Mark failed: never retried automatically, so a broken upstream cannot cause a retry storm.
    console.error("classify failed", id, String(e));
    await env.DB.prepare("UPDATE photos SET status = 'failed', error = ? WHERE id = ?").bind(`classify: ${String(e).slice(0, 300)}`, id).run();
  }
}

type GenResult = "generated" | "failed" | "cap" | "nokey" | "missing";

async function generate(env: Env, id: string): Promise<GenResult> {
  if (!env.OPENROUTER_API_KEY) return "nokey";
  const row = await env.DB.prepare("SELECT r2_key, mime FROM photos WHERE id = ? AND status IN ('classified','failed')")
    .bind(id)
    .first<{ r2_key: string; mime: string }>();
  if (!row) return "missing";
  // The cap is taken BEFORE the paid call and never given back: failures count, so we never exceed it.
  if (!(await take(env, "gen", Number(env.DAILY_GEN_CAP)))) return "cap";
  try {
    const obj = await env.PHOTOS.get(row.r2_key);
    if (!obj) throw new Error("original missing");
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        "content-type": "application/json",
        "HTTP-Referer": "https://riosemfio.com",
        "X-Title": "Rio sem Fio",
      },
      body: JSON.stringify({
        model: env.IMAGE_MODEL,
        modalities: ["image", "text"],
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: GENERATE_PROMPT },
              { type: "image_url", image_url: { url: `data:${row.mime};base64,${b64(await obj.arrayBuffer())}` } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(150_000),
    });
    if (!res.ok) throw new Error(`openrouter ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const img = findImage(await res.json());
    if (!img) throw new Error("openrouter returned no image");
    const key = `g/${id}`;
    await env.PHOTOS.put(key, Buffer.from(img.data, "base64"), { httpMetadata: { contentType: img.mime } });
    await env.DB.prepare("UPDATE photos SET status = 'generated', generated_key = ?, generated_at = ?, error = NULL WHERE id = ?")
      .bind(key, Date.now(), id)
      .run();
    return "generated";
  } catch (e) {
    console.error("generate failed", id, String(e));
    await env.DB.prepare("UPDATE photos SET status = 'failed', error = ? WHERE id = ?").bind(`generate: ${String(e).slice(0, 300)}`, id).run();
    return "failed";
  }
}

/** Cron: finish stuck classifications, then generate the best-ranked photos within the daily cap. */
async function tick(env: Env) {
  const stuck = await env.DB.prepare(
    "SELECT id FROM photos WHERE status = 'queued' AND created_at < ? ORDER BY created_at LIMIT 5",
  )
    .bind(Date.now() - 10 * 60_000)
    .all<{ id: string }>();
  for (const r of stuck.results) await classify(env, r.id);

  if (!env.OPENROUTER_API_KEY) return { generated: 0, reason: "no OPENROUTER_API_KEY" };
  const top = await env.DB.prepare(
    `SELECT id FROM photos WHERE status = 'classified' AND is_test = 0 ORDER BY ${RANK_SQL} DESC, created_at LIMIT ?`,
  )
    .bind(Number(env.GEN_PER_CRON))
    .all<{ id: string }>();
  let generated = 0;
  for (const r of top.results) {
    const out = await generate(env, r.id);
    if (out === "generated") generated++;
    if (out === "cap") break;
  }
  return { generated, candidates: top.results.length };
}

// ---------- public API ----------

app.post("/api/upload", async (c) => {
  if (!sameOrigin(c)) return c.json({ error: "origem inválida" }, 403);
  const { success } = await c.env.UPLOAD_LIMIT.limit({ key: ip(c) });
  if (!success) return c.json({ error: "calma! tente de novo em um minuto" }, 429);

  const len = Number(c.req.header("content-length") ?? 0);
  if (len > MAX_BYTES + 64_000) return c.json({ error: "foto grande demais (máx. 8 MB)" }, 413);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("photo");
  if (!file || typeof file === "string") return c.json({ error: "manda uma foto" }, 400);
  if (file.size > MAX_BYTES) return c.json({ error: "foto grande demais (máx. 8 MB)" }, 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffImage(bytes);
  if (!mime) return c.json({ error: "só JPG, PNG ou WebP" }, 415);

  // Every upload costs one vision call: hard daily budget.
  if (!(await take(c.env, "upload", Number(c.env.DAILY_UPLOAD_CAP)))) {
    return c.json({ error: "recebemos fotos demais hoje. volta amanhã!" }, 503);
  }

  const isTest = c.req.header("x-riosemfio-test") === "1" || form?.get("test") === "1";
  const id = crypto.randomUUID();
  const key = `o/${id}`;
  await c.env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: mime } });
  await c.env.DB.prepare("INSERT INTO photos (id, r2_key, mime, created_at, ip_hash, is_test) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, key, mime, Date.now(), await ipHash(ip(c)), +isTest)
    .run();
  c.executionCtx.waitUntil(classify(c.env, id));
  return c.json({ id, status: "queued" });
});

app.get("/api/photo/:id", async (c) => {
  const r = await c.env.DB.prepare(
    "SELECT status, is_rio, ok, score_wires, score_chaos, score_beauty, caption FROM photos WHERE id = ?",
  )
    .bind(c.req.param("id"))
    .first();
  return r ? c.json(r) : c.json({ error: "não achei" }, 404);
});

app.get("/api/gallery", async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT id, caption, score_wires, score_chaos, score_beauty FROM photos
     WHERE status = 'generated' AND is_test = 0 ORDER BY generated_at DESC LIMIT 60`,
  ).all();
  const today = await used(c.env, "gen");
  c.header("cache-control", "public, max-age=60");
  return c.json({ photos: rows.results, today, cap: Number(c.env.DAILY_GEN_CAP) });
});

// Images are public only once generated (classified + made). Admin can see everything.
app.get("/img/:kind/:id", async (c) => {
  const { kind, id } = c.req.param();
  if (kind !== "o" && kind !== "g") return c.notFound();
  const admin = await isAdmin(c);
  if (!admin) {
    const r = await c.env.DB.prepare("SELECT 1 FROM photos WHERE id = ? AND status = 'generated' AND is_test = 0").bind(id).first();
    if (!r) return c.notFound();
  }
  const obj = await c.env.PHOTOS.get(`${kind}/${id}`);
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: {
      "content-type": obj.httpMetadata?.contentType ?? "image/jpeg",
      "cache-control": admin ? "private, no-store" : "public, max-age=86400",
    },
  });
});

app.post("/api/pix", async (c) => {
  if (!sameOrigin(c)) return c.json({ error: "origem inválida" }, 403);
  if (!c.env.ABACATEPAY_API_KEY) return c.json({ soon: true }, 503);
  const { success } = await c.env.PIX_LIMIT.limit({ key: ip(c) });
  if (!success) return c.json({ error: "calma! tente de novo em um minuto" }, 429);
  const body = await c.req.json<{ reais?: number }>().catch(() => ({}) as { reais?: number });
  const reais = Math.round(Number(body.reais));
  if (!(reais >= 1 && reais <= 1000)) return c.json({ error: "valor entre R$ 1 e R$ 1000" }, 400);
  const res = await fetch("https://api.abacatepay.com/v2/transparents/create", {
    method: "POST",
    headers: { authorization: `Bearer ${c.env.ABACATEPAY_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      method: "PIX",
      data: { amount: reais * 100, description: "Rio sem Fio: doação para gerar imagens", expiresIn: 1800 },
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch((e) => e as Error);
  if (res instanceof Error || !res.ok) {
    console.error("abacatepay failed", res instanceof Error ? String(res) : res.status);
    return c.json({ error: "o Pix não respondeu agora. tenta de novo daqui a pouco" }, 502);
  }
  const { data } = await res.json<{ data: { brCode: string; brCodeBase64: string; expiresAt: string } }>();
  const qr = data.brCodeBase64.startsWith("data:") ? data.brCodeBase64 : `data:image/png;base64,${data.brCodeBase64}`;
  return c.json({ brCode: data.brCode, qr, expiresAt: data.expiresAt });
});

// ---------- admin (Bearer ADMIN_TOKEN) ----------

app.use("/admin/*", async (c, next) => {
  if (!c.env.ADMIN_TOKEN) return c.json({ error: "ADMIN_TOKEN not set" }, 503);
  if (!(await isAdmin(c))) return c.json({ error: "unauthorized" }, 401);
  await next();
});

app.get("/admin/photos", async (c) => {
  const status = c.req.query("status");
  const rows = await c.env.DB.prepare(
    `SELECT id, status, is_test, is_rio, ok, score_wires, score_chaos, score_beauty, ${RANK_SQL} AS rank, caption, error, created_at
     FROM photos ${status ? "WHERE status = ?1" : ""} ORDER BY created_at DESC LIMIT 200`,
  )
    .bind(...(status ? [status] : []))
    .all();
  return c.json({
    photos: rows.results,
    today: { gen: await used(c.env, "gen"), upload: await used(c.env, "upload") },
    caps: { gen: Number(c.env.DAILY_GEN_CAP), upload: Number(c.env.DAILY_UPLOAD_CAP) },
    keys: { openrouter: !!c.env.OPENROUTER_API_KEY, abacatepay: !!c.env.ABACATEPAY_API_KEY },
  });
});
app.post("/admin/generate/:id", async (c) => c.json({ result: await generate(c.env, c.req.param("id")) }));
app.post("/admin/classify/:id", async (c) => {
  await classify(c.env, c.req.param("id"));
  return c.json(await c.env.DB.prepare("SELECT status, error FROM photos WHERE id = ?").bind(c.req.param("id")).first());
});
app.post("/admin/reject/:id", async (c) => {
  await c.env.DB.prepare("UPDATE photos SET status = 'rejected' WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ ok: true });
});
app.post("/admin/tick", async (c) => c.json(await tick(c.env)));

export default {
  fetch: app.fetch,
  scheduled: (_e: ScheduledController, env: Env, ctx: ExecutionContext) => ctx.waitUntil(tick(env)),
} satisfies ExportedHandler<Env>;
