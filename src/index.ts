import { Hono, type Context } from "hono";
import { IDENTITY_HEADER, mcpAuthorized } from "./auth";
import { CLIENT_ID, MAX_BYTES, dayKey, galleryCursor, galleryQuery, parsePhotoLocation, parseSwitches, publicLocation, queueState, sniffImage } from "./core";
import { handleMcp } from "./mcp";
import { type Env, PIX_EXPIRES_S, budgets, classifyAndQueue, critique, generate, listPhotos, reclassify, onGenQueue, onPixEvent, reject, shareImage, take, tick, used, validImgSig, verifyAbacatepay } from "./ops";
import { sharePage, missingPage } from "./share";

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

async function isAdmin(c: C) {
  const want = c.env.ADMIN_TOKEN;
  const got = (c.req.header("authorization") ?? "").replace(/^Bearer /, "");
  if (!want || got.length !== want.length) return false;
  const e = new TextEncoder();
  return crypto.subtle.timingSafeEqual(e.encode(got), e.encode(want));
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
  const location = parsePhotoLocation(form?.get("location"));
  const id = crypto.randomUUID();
  const key = `o/${id}`;
  await c.env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: mime } });
  await c.env.DB.prepare("INSERT INTO photos (id, r2_key, mime, created_at, ip_hash, is_test, location) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, key, mime, Date.now(), await ipHash(ip(c)), +isTest, location ? JSON.stringify(location) : null)
    .run();
  c.executionCtx.waitUntil(classifyAndQueue(c.env, id));
  return c.json({ id, status: "queued" });
});

app.get("/api/photo/:id", async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT status, is_rio, ok, score_wires, score_chaos, score_beauty, caption, credit, credit_url, generating_at,
        CASE WHEN status = 'generated' AND is_test = 0 THEN location END AS location
     FROM photos WHERE id = ?`,
  )
    .bind(c.req.param("id"))
    .first<Record<string, unknown> & { status: string; location: string | null; generating_at: number | null }>();
  if (!r) return c.json({ error: "não achei" }, 404);
  const { generating_at, ...rest } = r;
  // queue: now = being generated right now, soon = the hourly cron, later = today's cap is spent (tomorrow).
  const queue = r.status === "classified" ? queueState(r, await used(c.env, "gen"), Number(c.env.DAILY_GEN_CAP)) : null;
  return c.json({ ...rest, queue, location: publicLocation(r.location) });
});

app.get("/api/gallery", async (c) => {
  const q = galleryQuery(c.req.query("sort"), c.req.query("cursor"), c.req.query("limit"));
  const rows = (await c.env.DB.prepare(q.sql).bind(...q.args).all<{ id: string; sort_key: number; generated_at: number }>()).results;
  const photos = rows.slice(0, q.limit).map(({ sort_key: _, ...p }) => p);
  const next = rows.length > q.limit ? galleryCursor(rows[q.limit - 1]) : null;
  const today = await used(c.env, "gen");
  c.header("cache-control", "public, max-age=60");
  return c.json({ photos, next, today, cap: Number(c.env.DAILY_GEN_CAP) });
});

// One like per device (client_id from localStorage). Idempotent: liked=true inserts-or-ignores, false deletes.
app.post("/api/like/:id", async (c) => {
  if (!sameOrigin(c)) return c.json({ error: "origem inválida" }, 403);
  const { success } = await c.env.LIKE_LIMIT.limit({ key: ip(c) });
  if (!success) return c.json({ error: "calma! tente de novo em um minuto" }, 429);
  const b = await c.req.json<{ client_id?: unknown; liked?: unknown }>().catch(() => ({}) as { client_id?: unknown; liked?: unknown });
  if (typeof b.client_id !== "string" || !CLIENT_ID.test(b.client_id) || typeof b.liked !== "boolean") {
    return c.json({ error: "pedido inválido" }, 400);
  }
  const id = c.req.param("id");
  const photo = await c.env.DB.prepare("SELECT like_count FROM photos WHERE id = ? AND status = 'generated' AND is_test = 0")
    .bind(id)
    .first<{ like_count: number }>();
  if (!photo) return c.json({ error: "não achei" }, 404);
  // Test traffic is validated end to end but never changes a real photo's count.
  if (c.req.header("x-riosemfio-test") === "1") return c.json({ liked: b.liked, count: photo.like_count, test: true });
  const client = b.client_id.toLowerCase();
  const [, r] = await c.env.DB.batch([
    b.liked
      ? c.env.DB.prepare("INSERT OR IGNORE INTO likes (photo_id, client_id, created_at) VALUES (?, ?, ?)").bind(id, client, Date.now())
      : c.env.DB.prepare("DELETE FROM likes WHERE photo_id = ? AND client_id = ?").bind(id, client),
    c.env.DB.prepare("UPDATE photos SET like_count = (SELECT COUNT(*) FROM likes WHERE photo_id = ?1) WHERE id = ?1 RETURNING like_count").bind(id),
  ]);
  return c.json({ liked: b.liked, count: (r.results[0] as { like_count: number }).like_count });
});

// Before/after switches, batched by the page (≤ 1 request / 5 s + one beacon on hide). Aggregated per photo per day.
app.post("/api/events", async (c) => {
  if (!sameOrigin(c)) return c.json({ error: "origem inválida" }, 403);
  const { success } = await c.env.LIKE_LIMIT.limit({ key: ip(c) });
  if (!success) return c.json({ error: "calma! tente de novo em um minuto" }, 429);
  type Body = { client_id?: unknown; switches?: unknown; shares?: unknown };
  const b = await c.req.json<Body>().catch(() => ({}) as Body);
  const items = parseSwitches(b.switches ?? {});
  const shareItems = parseSwitches(b.shares ?? {}); // share clicks: { [photo_id]: n }, same shape
  if (typeof b.client_id !== "string" || !CLIENT_ID.test(b.client_id) || !items || !shareItems) return c.json({ error: "pedido inválido" }, 400);
  const ids = [...new Set([...items, ...shareItems].map(([id]) => id))];
  if (!ids.length) return c.json({ accepted: 0 });
  const known = new Set(
    (
      await c.env.DB.prepare(`SELECT id FROM photos WHERE id IN (${ids.map(() => "?").join(",")}) AND status = 'generated' AND is_test = 0`)
        .bind(...ids)
        .all<{ id: string }>()
    ).results.map((r) => r.id),
  );
  const ok = items.filter(([id]) => known.has(id));
  const okShares = shareItems.filter(([id]) => known.has(id));
  const accepted = ok.length + okShares.length;
  // Test traffic is validated end to end but never written.
  if (c.req.header("x-riosemfio-test") === "1") return c.json({ accepted, test: true });
  if (!accepted) return c.json({ accepted: 0 });
  const day = dayKey();
  const client = b.client_id.toLowerCase();
  await c.env.DB.batch(
    ok.flatMap(([id, n]) => [
      c.env.DB.prepare("INSERT INTO switch_daily (photo_id, day, switches) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET switches = switches + excluded.switches").bind(id, day, n),
      c.env.DB.prepare("INSERT OR IGNORE INTO switch_devices (photo_id, client_id) VALUES (?, ?)").bind(id, client),
    ]).concat(
      okShares.map(([id, n]) =>
        c.env.DB.prepare("INSERT INTO switch_daily (photo_id, day, switches, shares) VALUES (?, ?, 0, ?) ON CONFLICT DO UPDATE SET shares = shares + excluded.shares").bind(id, day, n),
      ),
    ),
  );
  return c.json({ accepted });
});

app.get("/api/map", async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT id, caption, score_wires, credit, credit_url, location FROM photos
     WHERE status = 'generated' AND is_test = 0 AND json_extract(location, '$.lat') IS NOT NULL
     ORDER BY generated_at DESC LIMIT 500`,
  ).all<{ location: string }>();
  c.header("cache-control", "public, max-age=60");
  return c.json({ photos: rows.results.map((photo) => ({ ...photo, location: publicLocation(photo.location) })) });
});

// Images are public only once generated (classified + made). Admin can see everything.
app.get("/img/:kind/:id", async (c) => {
  const { kind, id } = c.req.param();
  if (kind !== "o" && kind !== "g" && kind !== "s") return c.notFound();
  const admin = (await isAdmin(c)) || (await validImgSig(c.env, kind, id, c.req.query("exp"), c.req.query("sig")));
  if (!admin) {
    const r = await c.env.DB.prepare("SELECT 1 FROM photos WHERE id = ? AND status = 'generated' AND is_test = 0").bind(id).first();
    if (!r) return c.notFound();
  }
  const cache = admin ? "private, no-store" : "public, max-age=86400";
  const obj = await c.env.PHOTOS.get(`${kind}/${id}`);
  if (!obj && kind === "s") {
    // Share card: built once on first request (photos generated before it existed), else the "after" image.
    const built = await shareImage(c.env, id);
    if (built) return new Response(built, { headers: { "content-type": "image/jpeg", "cache-control": cache } });
    const g = await c.env.PHOTOS.get(`g/${id}`);
    if (!g) return c.notFound();
    return new Response(g.body, { headers: { "content-type": g.httpMetadata?.contentType ?? "image/jpeg", "cache-control": "public, max-age=600" } });
  }
  if (!obj) return c.notFound();
  return new Response(obj.body, { headers: { "content-type": obj.httpMetadata?.contentType ?? "image/jpeg", "cache-control": cache } });
});

// Share page: public only for generated, non-test photos. Server-rendered so link previews get the OG tags.
app.get("/f/:id", async (c) => {
  const p = await c.env.DB.prepare("SELECT id, caption, credit, credit_url FROM photos WHERE id = ? AND status = 'generated' AND is_test = 0")
    .bind(c.req.param("id"))
    .first<{ id: string; caption: string | null; credit: string | null; credit_url: string | null }>();
  if (!p) return c.html(missingPage(), 404);
  c.header("cache-control", "public, max-age=300");
  return c.html(sharePage(p, new URL(c.req.url).origin));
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
      data: { amount: reais * 100, description: "Rio sem Fio: doação para gerar imagens", expiresIn: PIX_EXPIRES_S, metadata: { app: "riosemfio" } },
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch((e) => e as Error);
  if (res instanceof Error || !res.ok) {
    console.error("abacatepay failed", res instanceof Error ? String(res) : res.status);
    return c.json({ error: "o Pix não respondeu agora. tenta de novo daqui a pouco" }, 502);
  }
  const { data } = await res.json<{ data: { id: string; brCode: string; brCodeBase64: string; expiresAt: string } }>();
  await c.env.DB.prepare("INSERT OR IGNORE INTO donations (id, amount_cents, created_at, is_test) VALUES (?, ?, ?, ?)")
    .bind(data.id, reais * 100, Date.now(), +(c.req.header("x-riosemfio-test") === "1"))
    .run();
  const qr = data.brCodeBase64.startsWith("data:") ? data.brCodeBase64 : `data:image/png;base64,${data.brCodeBase64}`;
  return c.json({ brCode: data.brCode, qr, expiresAt: data.expiresAt });
});

// AbacatePay webhook v2 (event transparent.completed). Register https://riosemfio.com/api/pix/webhook in their
// dashboard (Integração → Webhooks) with secret = ABACATEPAY_WEBHOOK_SECRET.
app.post("/api/pix/webhook", async (c) => {
  const raw = await c.req.text(); // the signature covers the exact bytes
  if (!(await verifyAbacatepay(raw, c.req.raw, c.env.ABACATEPAY_WEBHOOK_SECRET))) return c.text("unauthorized", 401);
  let event: unknown;
  try {
    event = JSON.parse(raw);
  } catch {
    return c.text("bad json", 400);
  }
  return c.json({ result: await onPixEvent(c.env, event) }); // written before the 2xx: a D1 failure is a 500, which AbacatePay retries
});

// ---------- admin (Bearer ADMIN_TOKEN) ----------

app.use("/admin/*", async (c, next) => {
  if (!c.env.ADMIN_TOKEN) return c.json({ error: "ADMIN_TOKEN not set" }, 503);
  if (!(await isAdmin(c))) return c.json({ error: "unauthorized" }, 401);
  await next();
});

app.get("/admin/photos", async (c) => c.json({ photos: await listPhotos(c.env, { status: c.req.query("status"), limit: 200 }), ...(await budgets(c.env)) }));
// ?force=1 redoes an already generated photo (replaces its "after"); still one unit of DAILY_GEN_CAP.
app.post("/admin/generate/:id", async (c) => c.json({ result: await generate(c.env, c.req.param("id"), c.req.query("force") === "1") }));
app.post("/admin/critique/:id", async (c) => c.json({ result: await critique(c.env, c.req.param("id")) }));
app.post("/admin/classify/:id", async (c) => {
  const result = await reclassify(c.env, c.req.param("id"));
  return c.json({ result, ...(await c.env.DB.prepare("SELECT status, error FROM photos WHERE id = ?").bind(c.req.param("id")).first()) });
});
app.post("/admin/reject/:id", async (c) => c.json({ ok: await reject(c.env, c.req.param("id")) }));
app.post("/admin/credit/:id", async (c) => {
  const b = await c.req.json<{ credit?: string; credit_url?: string }>().catch(() => ({}) as { credit?: string; credit_url?: string });
  const credit = b.credit?.trim().slice(0, 200) || null;
  const url = b.credit_url?.trim() || null;
  if (url && !/^https:\/\/[^\s"<>]+$/.test(url)) return c.json({ error: "credit_url must be https" }, 400);
  const r = await c.env.DB.prepare("UPDATE photos SET credit = ?, credit_url = ? WHERE id = ?").bind(credit, url, c.req.param("id")).run();
  return c.json({ ok: r.meta.changes > 0 });
});
app.post("/admin/tick", async (c) => c.json(await tick(c.env)));

// ---------- admin MCP (deco.chat identity in ADMIN_EMAILS, or ADMIN_TOKEN) ----------
// deco.chat's web app calls /mcp from the browser: the preflight carries no credentials, so it is answered
// before auth, and every answer (401/403 too) says the deco.chat origin may read it.
const MCP_ORIGINS = ["https://chat.decocms.com"];
const cors = (origin: string | undefined): Record<string, string> =>
  origin && MCP_ORIGINS.includes(origin)
    ? {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
        "access-control-allow-headers": "content-type, accept, authorization, mcp-session-id, mcp-protocol-version, x-deco-chat-identity, x-mcp-auth",
        "access-control-expose-headers": "mcp-session-id",
        "access-control-max-age": "600",
        vary: "origin",
      }
    : {};
app.all("/mcp", async (c) => {
  const h = cors(c.req.header("origin"));
  if (c.req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  // A rejected deco.chat identity is 403 (its spec): a 401 would send deco.chat looking for an OAuth login.
  const res = (await mcpAuthorized(c.req.raw, c.env))
    ? await handleMcp(c.req.raw, c.env)
    : c.req.header(IDENTITY_HEADER)
      ? c.json({ error: "deco.chat identity not allowed here" }, 403)
      : c.json({ error: "unauthorized" }, 401);
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(h)) out.headers.set(k, v);
  return out;
});

export default {
  fetch: app.fetch,
  scheduled: (_e: ScheduledController, env: Env, ctx: ExecutionContext) => ctx.waitUntil(tick(env)),
  queue: (batch: MessageBatch<{ id: string }>, env: Env) => onGenQueue(batch, env),
} satisfies ExportedHandler<Env, { id: string }>;
