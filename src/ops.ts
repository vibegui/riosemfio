// Worker logic shared by the HTTP routes (src/index.ts) and the admin MCP (src/mcp.ts): budgets, AI calls, moderation.
import { CAPTION_PROMPT, CRITIQUE_QUESTIONS, GENERATE_PROMPT, GENERATING_MS, INSTANT_PER_IP, JUDGE_QUESTIONS, PROMPT_VERSION, SPEND_ALERTS, fromCritique, type JevAnswers, RANK_SQL, dayKey, eligible, findImage, fromJev, spendLevel } from "./core";

export type Env = {
  DB: D1Database;
  PHOTOS: R2Bucket;
  AI: Ai;
  IMAGES: ImagesBinding;
  ASSETS: Fetcher;
  UPLOAD_LIMIT: RateLimit;
  PIX_LIMIT: RateLimit;
  LIKE_LIMIT: RateLimit;
  GEN_QUEUE?: Queue<{ id: string }>; // instant generation right after approval (consumer: onGenQueue)
  DAILY_GEN_CAP: string;
  DAILY_UPLOAD_CAP: string;
  DAILY_CRITIQUE_CAP?: string; // Jev self-critique calls per day; default DAILY_GEN_CAP
  GEN_PER_CRON: string;
  JUDGE_MODEL: string; // Jev on OpenRouter's Decisions API
  CAPTION_MODEL: string; // Workers AI, Portuguese caption only
  IMAGE_MODEL: string;
  ADMIN_EMAILS?: string; // deco.chat identities allowed on /mcp
  ADMIN_TOKEN?: string;
  OPENROUTER_API_KEY?: string;
  ABACATEPAY_API_KEY?: string;
  ABACATEPAY_WEBHOOK_SECRET?: string; // same value as registered in AbacatePay → Webhooks
  EMAIL?: SendEmail; // Cloudflare Email Sending (riosemfio.com), spend alerts only
  ALERT_EMAIL?: string;
};
/** Atomically take one unit of a daily budget. false = budget spent, do nothing. */
export async function take(env: Env, name: string, cap: number): Promise<boolean> {
  if (cap <= 0) return false;
  const row = await env.DB.prepare(
    "INSERT INTO counters (k, n) VALUES (?1, 1) ON CONFLICT(k) DO UPDATE SET n = n + 1 WHERE n < ?2 RETURNING n",
  )
    .bind(`${name}:${dayKey()}`, cap)
    .first<{ n: number }>();
  return !!row;
}

export async function used(env: Env, name: string) {
  const r = await env.DB.prepare("SELECT n FROM counters WHERE k = ?").bind(`${name}:${dayKey()}`).first<{ n: number }>();
  return r?.n ?? 0;
}

export const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");


// ---------- AI ----------

/** Jev reads 256-1568 px per side, JPEG/PNG only, no EXIF rotation: normalize every original to that. */
async function judgeImage(env: Env, obj: R2ObjectBody) {
  const out = await env.IMAGES.input(obj.body)
    .transform({ width: 1568, height: 1568, fit: "scale-down" })
    .output({ format: "image/jpeg", quality: 85 });
  return `data:image/jpeg;base64,${b64(await out.response().arrayBuffer())}`;
}

async function judge(env: Env, state: unknown[], questions: object = JUDGE_QUESTIONS) {
  if (!env.OPENROUTER_API_KEY) throw new Error("no OPENROUTER_API_KEY");
  const res = await fetch("https://openrouter.ai/api/alpha/decisions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "content-type": "application/json", "HTTP-Referer": "https://riosemfio.com", "X-Title": "Rio sem Fio" },
    body: JSON.stringify({ model: env.JUDGE_MODEL, state, questions }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`jev ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const o = (await res.json()) as { model?: string; answers?: JevAnswers; usage?: { cost?: number } };
  if (!o.answers) throw new Error("jev returned no answers");
  return o;
}

/** Caption is decoration: a failure here never fails the classification. */
async function caption(env: Env, url: string) {
  try {
    const out = (await env.AI.run(env.CAPTION_MODEL as any, {
      messages: [{ role: "user", content: [{ type: "text", text: CAPTION_PROMPT }, { type: "image_url", image_url: { url } }] }],
      max_tokens: 60,
      temperature: 0,
    } as any)) as { response?: unknown };
    return typeof out?.response === "string" ? out.response : "";
  } catch (e) {
    console.error("caption failed", String(e));
    return "";
  }
}

/** Instant slot: queue on, today's gen cap not spent yet, and one of the uploader's INSTANT_PER_IP for today. */
async function instantSlot(env: Env, row: { ip_hash: string; is_test: number }) {
  if (row.is_test || !env.GEN_QUEUE || !env.OPENROUTER_API_KEY) return false;
  if ((await used(env, "gen")) >= Number(env.DAILY_GEN_CAP)) return false;
  return take(env, `geninst:${row.ip_hash}`, INSTANT_PER_IP);
}

/** instant = an upload: an approved photo may get an instant slot. true = slot taken (generating_at set with the status). */
export async function classify(env: Env, id: string, instant = false): Promise<boolean> {
  const row = await env.DB.prepare("SELECT r2_key, ip_hash, is_test FROM photos WHERE id = ?").bind(id).first<{ r2_key: string; ip_hash: string; is_test: number }>();
  if (!row) return false;
  try {
    const obj = await env.PHOTOS.get(row.r2_key);
    if (!obj) throw new Error("original missing");
    const url = await judgeImage(env, obj);
    const [jev, text] = await Promise.all([judge(env, ["A photo uploaded to Rio sem Fio:", { type: "image_url", image_url: { url } }]), caption(env, url)]);
    const raw = JSON.stringify({ model: jev.model, answers: jev.answers, cost: jev.usage?.cost }).slice(0, 8000);
    const s = fromJev(jev.answers!, text);
    const now = instant && eligible(s) && (await instantSlot(env, row));
    // A reclassified photo already in the gallery stays there: only the scores change.
    await env.DB.prepare(
      `UPDATE photos SET status = CASE WHEN status = 'generated' THEN status ELSE ? END, is_rio = ?, ok = ?, score_wires = ?, score_chaos = ?, score_beauty = ?, caption = ?, raw = ?, error = NULL, generating_at = ? WHERE id = ?`,
    )
      .bind(eligible(s) ? "classified" : "rejected", +s.is_rio, +s.ok, s.wires, s.chaos, s.beauty, s.caption, raw, now ? Date.now() : null, id)
      .run();
    return now;
  } catch (e) {
    // Mark failed: never retried automatically, so a broken upstream cannot cause a retry storm.
    console.error("classify failed", id, String(e));
    await env.DB.prepare("UPDATE photos SET status = 'failed', error = ? WHERE id = ?").bind(`classify: ${String(e).slice(0, 300)}`, id).run();
    return false;
  }
}

/** Upload path: classify, then hand an approved photo with an instant slot to the queue (generate() still takes the gen cap). */
export async function classifyAndQueue(env: Env, id: string) {
  if (!(await classify(env, id, true))) return;
  try {
    await env.GEN_QUEUE!.send({ id });
  } catch (e) {
    console.error("gen queue send failed", id, String(e)); // stays classified: the cron takes it
    await env.DB.prepare("UPDATE photos SET generating_at = NULL WHERE id = ?").bind(id).run();
  }
}

/** Queue consumer (max_retries 0): one generation per message, never retried. */
export async function onGenQueue(batch: MessageBatch<{ id: string }>, env: Env) {
  for (const m of batch.messages) {
    await generate(env, m.body.id).catch((e) => console.error("queued generate failed", m.body.id, String(e)));
    m.ack();
  }
}

export type GenResult = "generated" | "failed" | "cap" | "nokey" | "missing";

/** force = redo an already generated photo (replaces its "after"). Same cap either way. */
export async function generate(env: Env, id: string, force = false): Promise<GenResult> {
  if (!env.OPENROUTER_API_KEY) return "nokey";
  const row = await env.DB.prepare(`SELECT r2_key, mime FROM photos WHERE id = ? AND status IN ('classified','failed'${force ? ",'generated'" : ""})`)
    .bind(id)
    .first<{ r2_key: string; mime: string }>();
  if (!row) return "missing";
  // The cap is taken BEFORE the paid call and never given back: failures count, so we never exceed it.
  const mark = (at: number | null) => env.DB.prepare("UPDATE photos SET generating_at = ? WHERE id = ?").bind(at, id).run();
  if (!(await take(env, "gen", Number(env.DAILY_GEN_CAP)))) {
    await mark(null);
    return "cap";
  }
  await mark(Date.now()); // in flight: the page shows "generating now", the cron skips it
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
        // Google AI Studio rejects some requests with "max_output_tokens is not supported" (400, no fallback on 400s);
        // Vertex serves the same model without that. Prefer it; AI Studio stays as fallback for outages.
        provider: { order: ["google-vertex"], allow_fallbacks: true },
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
    await env.DB.prepare("UPDATE photos SET status = 'generated', generated_key = ?, generated_at = ?, gen_prompt_version = ?, critique = NULL, critique_score = NULL, needs_review = 0, error = NULL, generating_at = NULL WHERE id = ?",
    )
      .bind(key, Date.now(), PROMPT_VERSION, id)
      .run();
    await shareImage(env, id); // never throws: /img/s builds it lazily when missing
    await critique(env, id); // never throws: a failed critique doesn't fail the generation
    return "generated";
  } catch (e) {
    console.error("generate failed", id, String(e));
    await env.DB.prepare("UPDATE photos SET status = 'failed', error = ?, generating_at = NULL WHERE id = ?").bind(`generate: ${String(e).slice(0, 300)}`, id).run();
    return "failed";
  }
}

/**
 * Share card for /f/:id (og:image): before | after side by side, 1200x630 JPEG in R2 at s/<id>. Images binding only,
 * no paid model call. Never throws; null = couldn't build (the caller falls back to the "after" image).
 */
export async function shareImage(env: Env, id: string): Promise<ArrayBuffer | null> {
  try {
    const row = await env.DB.prepare("SELECT r2_key, generated_key FROM photos WHERE id = ? AND status = 'generated'").bind(id).first<{ r2_key: string; generated_key: string | null }>();
    if (!row?.generated_key) return null;
    const [o, g] = await Promise.all([env.PHOTOS.get(row.r2_key), env.PHOTOS.get(row.generated_key)]);
    if (!o || !g) return null;
    const [ob, gb] = await Promise.all([o.arrayBuffer(), g.arrayBuffer()]);
    const half = (b: ArrayBuffer) => env.IMAGES.input(new Response(b).body!).transform({ width: 596, height: 630, fit: "cover" });
    // The 8 px gap in the middle shows the blurred "after" underneath: a soft divider.
    const out = await env.IMAGES.input(new Response(gb).body!)
      .transform({ width: 1200, height: 630, fit: "cover", blur: 40 })
      .draw(half(ob), { left: 0, top: 0 })
      .draw(half(gb), { right: 0, top: 0 })
      .output({ format: "image/jpeg", quality: 82 });
    const buf = await out.response().arrayBuffer();
    await env.PHOTOS.put(`s/${id}`, buf, { httpMetadata: { contentType: "image/jpeg" } });
    return buf;
  } catch (e) {
    console.error("share image failed", id, String(e));
    return null;
  }
}

export type CritiqueResult = "ok" | "flagged" | "failed" | "cap" | "missing";

/**
 * Jev compares the original with the generated image (typed questions). Flags set needs_review = 1: nothing is
 * hidden or regenerated automatically. Bounded by DAILY_CRITIQUE_CAP (default DAILY_GEN_CAP). Never throws.
 */
export async function critique(env: Env, id: string): Promise<CritiqueResult> {
  try {
    const row = await env.DB.prepare("SELECT r2_key, generated_key FROM photos WHERE id = ? AND status = 'generated'").bind(id).first<{ r2_key: string; generated_key: string | null }>();
    if (!row?.generated_key || !env.OPENROUTER_API_KEY) return "missing";
    if (!(await take(env, "critique", Number(env.DAILY_CRITIQUE_CAP ?? env.DAILY_GEN_CAP)))) return "cap";
    const [o, g] = await Promise.all([env.PHOTOS.get(row.r2_key), env.PHOTOS.get(row.generated_key)]);
    if (!o || !g) throw new Error("image missing");
    const [ou, gu] = await Promise.all([judgeImage(env, o), judgeImage(env, g)]);
    const img = (url: string) => ({ type: "image_url", image_url: { url } });
    const jev = await judge(
      env,
      ["Rio sem Fio edits a street photo to remove its exposed wires without changing the place. ORIGINAL photo:", img(ou), "EDITED photo:", img(gu)],
      CRITIQUE_QUESTIONS,
    );
    const c = fromCritique(jev.answers!);
    const raw = JSON.stringify({ ...c, prompt_version: PROMPT_VERSION, model: jev.model, answers: jev.answers, cost: jev.usage?.cost }).slice(0, 8000);
    await env.DB.prepare("UPDATE photos SET critique = ?, critique_score = ?, needs_review = ? WHERE id = ?").bind(raw, c.score, +c.needs_review, id).run();
    return c.needs_review ? "flagged" : "ok";
  } catch (e) {
    console.error("critique failed", id, String(e));
    return "failed";
  }
}

/** Cron: finish stuck classifications, then generate the best-ranked photos within the daily cap. */
export async function tick(env: Env) {
  await checkSpend(env);
  // Pix charges live PIX_EXPIRES_S; a late transparent.completed still flips expired → paid.
  await env.DB.prepare("UPDATE donations SET status = 'expired' WHERE status = 'pending' AND created_at < ?")
    .bind(Date.now() - PIX_EXPIRES_S * 1000)
    .run();
  const stuck = await env.DB.prepare(
    "SELECT id FROM photos WHERE status = 'queued' AND created_at < ? ORDER BY created_at LIMIT 5",
  )
    .bind(Date.now() - 10 * 60_000)
    .all<{ id: string }>();
  for (const r of stuck.results) await classify(env, r.id);

  if (!env.OPENROUTER_API_KEY) return { generated: 0, reason: "no OPENROUTER_API_KEY" };
  const top = await env.DB.prepare(
    `SELECT id FROM photos WHERE status = 'classified' AND is_test = 0 AND (generating_at IS NULL OR generating_at < ?)
     ORDER BY ${RANK_SQL} DESC, created_at LIMIT ?`,
  )
    .bind(Date.now() - GENERATING_MS, Number(env.GEN_PER_CRON))
    .all<{ id: string }>();
  let generated = 0;
  for (const r of top.results) {
    const out = await generate(env, r.id);
    if (out === "generated") generated++;
    if (out === "cap") break;
  }
  return { generated, candidates: top.results.length };
}


// ---------- OpenRouter spend (one GET per cron tick, no retries) ----------

const SPEND_KEYS = ["or:usage_c", "or:limit_c", "or:at", "or:level"];

export async function spend(env: Env) {
  const rows = await env.DB.prepare(`SELECT k, n FROM counters WHERE k IN (${SPEND_KEYS.map(() => "?").join(",")})`).bind(...SPEND_KEYS).all<{ k: string; n: number }>();
  const m: Record<string, number> = Object.fromEntries(rows.results.map((r) => [r.k, r.n]));
  if (m["or:at"] === undefined) return null;
  const usage_usd = m["or:usage_c"] / 100;
  const limit_usd = m["or:limit_c"] ? m["or:limit_c"] / 100 : null; // 0 = key has no limit
  return { usage_usd, limit_usd, pct: limit_usd ? +((usage_usd / limit_usd) * 100).toFixed(1) : null, at: m["or:at"], level: m["or:level"] ?? 0 };
}

/** Snapshot the project key's usage/limit; email once when it crosses a new SPEND_ALERTS level. Never throws. */
export async function checkSpend(env: Env, thresholds = SPEND_ALERTS) {
  if (!env.OPENROUTER_API_KEY) return null;
  try {
    const res = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${env.OPENROUTER_API_KEY}` }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`openrouter key ${res.status}`);
    const { data } = (await res.json()) as { data: { usage: number; usage_daily?: number; limit: number | null; limit_reset?: string | null } };
    // A daily-reset limit (US$20/day) is compared with today's usage; level drops back at midnight UTC, re-arming the alerts.
    const daily = data.limit_reset === "daily";
    const usage = daily ? (data.usage_daily ?? 0) : data.usage;
    const prev = (await spend(env))?.level ?? 0;
    const level = spendLevel(usage, data.limit, thresholds);
    const put = (k: string, n: number) => env.DB.prepare("INSERT INTO counters (k, n) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET n = excluded.n").bind(k, n);
    // Level is stored before mailing: a failed send is not retried every hour.
    await env.DB.batch([
      put("or:usage_c", Math.round(usage * 100)),
      put("or:limit_c", Math.round((data.limit ?? 0) * 100)),
      put("or:at", Date.now()),
      put("or:level", level),
    ]);
    const s = (await spend(env))!;
    if (level > prev && env.EMAIL && env.ALERT_EMAIL) {
      const text = `A chave OpenRouter do Rio sem Fio já gastou US$ ${s.usage_usd.toFixed(2)} de US$ ${s.limit_usd}${daily ? " hoje" : ""} (${s.pct}%).\nPassou de ${level}%. Para aumentar o limite: scripts/openrouter-key.sh ou openrouter.ai/settings/keys.\n\nAdmin: https://riosemfio.com/mcp`;
      await env.EMAIL.send({ to: env.ALERT_EMAIL, from: { email: "alertas@riosemfio.com", name: "Rio sem Fio" }, subject: `Rio sem Fio: OpenRouter em ${level}% do limite`, text, html: `<pre style="font:14px system-ui">${text}</pre>` } as any)
        .catch((e: unknown) => console.error("spend alert mail failed", String(e)));
    }
    return s;
  } catch (e) {
    console.error("checkSpend failed", String(e));
    return null;
  }
}

// ---------- admin (routes + MCP share these) ----------

export const STATUSES = ["queued", "classified", "generated", "rejected", "failed", "removed"] as const;
const COLS = `id, status, is_test, is_rio, ok, score_wires, score_chaos, score_beauty, ${RANK_SQL} AS rank, caption, error, raw, created_at, generated_at, gen_prompt_version, critique_score, needs_review, critique`;

export async function listPhotos(env: Env, f: { status?: string; is_test?: boolean; needs_review?: boolean; limit?: number; offset?: number } = {}) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.status) where.push(`status = ?${args.push(f.status)}`);
  if (f.is_test !== undefined) where.push(`is_test = ?${args.push(+f.is_test)}`);
  if (f.needs_review !== undefined) where.push(`needs_review = ?${args.push(+f.needs_review)}`);
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const rows = await env.DB.prepare(
    `SELECT ${COLS} FROM photos ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${Math.max(f.offset ?? 0, 0)}`,
  )
    .bind(...args)
    .all();
  return rows.results;
}

export const getPhoto = (env: Env, id: string) => env.DB.prepare(`SELECT ${COLS}, generated_key FROM photos WHERE id = ?`).bind(id).first();

export async function budgets(env: Env) {
  return {
    today: { gen: await used(env, "gen"), upload: await used(env, "upload"), critique: await used(env, "critique") },
    caps: { gen: Number(env.DAILY_GEN_CAP), upload: Number(env.DAILY_UPLOAD_CAP), critique: Number(env.DAILY_CRITIQUE_CAP ?? env.DAILY_GEN_CAP) },
    keys: { openrouter: !!env.OPENROUTER_API_KEY, abacatepay: !!env.ABACATEPAY_API_KEY },
    openrouter: await spend(env), // the key's real usage vs its limit, refreshed hourly by the cron
  };
}

/** Moderation: only these transitions; anything else is a no-op (changed = false). */
const setStatus = async (env: Env, id: string, to: string, from: string[]) =>
  (await env.DB.prepare(`UPDATE photos SET status = ? WHERE id = ? AND status IN (${from.map(() => "?").join(",")})`)
    .bind(to, id, ...from)
    .run()).meta.changes > 0;

export const reject = (env: Env, id: string) => setStatus(env, id, "rejected", ["queued", "classified", "generated", "failed"]);
/** Approve = eligible for the cron / generate_now. Never from removed (its original is gone). */
export const approve = (env: Env, id: string) => setStatus(env, id, "classified", ["queued", "rejected", "failed"]);

/** Remove: delete both images from R2 for good, keep the row (status 'removed') so analytics stay honest. */
export async function remove(env: Env, id: string) {
  const row = await env.DB.prepare("SELECT r2_key, generated_key FROM photos WHERE id = ?").bind(id).first<{ r2_key: string; generated_key: string | null }>();
  if (!row) return false;
  await env.PHOTOS.delete([row.r2_key, `s/${id}`, ...(row.generated_key ? [row.generated_key] : [])]);
  await env.DB.prepare("UPDATE photos SET status = 'removed', generated_key = NULL WHERE id = ?").bind(id).run();
  return true;
}

/** Re-run the vision model: one unit of the daily upload (= vision) budget, like an upload. */
export async function reclassify(env: Env, id: string): Promise<"ok" | "cap" | "missing"> {
  const row = await env.DB.prepare("SELECT 1 FROM photos WHERE id = ? AND status != 'removed'").bind(id).first();
  if (!row) return "missing";
  if (!(await take(env, "upload", Number(env.DAILY_UPLOAD_CAP)))) return "cap";
  await classify(env, id);
  return "ok";
}

/** Estimate only: list price per Nano Banana image via OpenRouter, in USD. Every gen unit taken counts (failures too). */
export const GEN_COST_USD = 0.04;
const DAY_SQL = (col: string) => `date(${col} / 1000 - 10800, 'unixepoch')`; // Rio day, same as dayKey()

export async function analytics(env: Env, days = 30, includeTest = false) {
  const since = Date.now() - days * 86400_000;
  const test = includeTest ? "" : "AND is_test = 0";
  const [perDay, gens, units, pixNew, pixPaid, swDay, swPhotos] = await Promise.all([
    env.DB.prepare(
      `SELECT ${DAY_SQL("created_at")} AS day, COUNT(*) AS uploads,
        SUM(status = 'classified') AS classified, SUM(status = 'rejected') AS rejected, SUM(status = 'failed') AS failed,
        SUM(status = 'removed') AS removed, SUM(status = 'queued') AS queued
       FROM photos WHERE created_at >= ? ${test} GROUP BY day ORDER BY day`,
    )
      .bind(since)
      .all<Record<string, number | string>>(),
    env.DB.prepare(`SELECT ${DAY_SQL("generated_at")} AS day, COUNT(*) AS generated FROM photos WHERE generated_at >= ? ${test} GROUP BY day`)
      .bind(since)
      .all<{ day: string; generated: number }>(),
    env.DB.prepare("SELECT k, n FROM counters WHERE k >= ? AND k LIKE 'gen:%'").bind(`gen:${dayKey(since)}`).all<{ k: string; n: number }>(),
    env.DB.prepare(`SELECT ${DAY_SQL("created_at")} AS day, COUNT(*) AS pix_created FROM donations WHERE created_at >= ? ${test} GROUP BY day`)
      .bind(since)
      .all<{ day: string; pix_created: number }>(),
    env.DB.prepare(
      `SELECT ${DAY_SQL("paid_at")} AS day, COUNT(*) AS pix_paid, SUM(amount_cents) AS pix_paid_cents FROM donations
       WHERE status = 'paid' AND paid_at >= ? ${test} GROUP BY day`,
    )
      .bind(since)
      .all<{ day: string; pix_paid: number; pix_paid_cents: number }>(),
    env.DB.prepare("SELECT day, SUM(switches) AS switches, SUM(shares) AS shares FROM switch_daily WHERE day >= ? GROUP BY day").bind(dayKey(since)).all<{ day: string; switches: number; shares: number }>(),
    // Per photo, all time (test photos are never written). Top 100 by switches.
    env.DB.prepare(
      `SELECT s.photo_id AS id, s.switches, (SELECT COUNT(*) FROM switch_devices d WHERE d.photo_id = s.photo_id) AS devices, p.caption, p.like_count AS likes
       FROM (SELECT photo_id, SUM(switches) AS switches FROM switch_daily GROUP BY photo_id) s JOIN photos p ON p.id = s.photo_id
       ORDER BY s.switches DESC LIMIT 100`,
    ).all<{ id: string; switches: number; devices: number; caption: string | null; likes: number }>(),
  ]);
  const byDay = new Map<string, Record<string, number | string>>();
  for (let t = since; t <= Date.now() + 86400_000; t += 86400_000) {
    const day = dayKey(t);
    byDay.set(day, { day, uploads: 0, classified: 0, rejected: 0, failed: 0, removed: 0, queued: 0, generated: 0, gen_units: 0, pix_created: 0, pix_paid: 0, pix_paid_cents: 0, switches: 0, shares: 0 });
  }
  for (const r of perDay.results) Object.assign(byDay.get(r.day as string) ?? {}, r);
  for (const r of gens.results) Object.assign(byDay.get(r.day) ?? {}, { generated: r.generated });
  for (const r of units.results) Object.assign(byDay.get(r.k.slice(4)) ?? {}, { gen_units: r.n });
  for (const r of [...pixNew.results, ...pixPaid.results, ...swDay.results]) Object.assign(byDay.get(r.day) ?? {}, r);
  const series = [...byDay.values()].filter((d) => (d.day as string) <= dayKey());
  const sum = (k: string) => series.reduce((n, d) => n + Number(d[k] ?? 0), 0);
  const genUnits = sum("gen_units");
  return {
    days,
    include_test: includeTest,
    series, // uploads by upload day, with each photo's CURRENT status; generated by generation day; gen_units = paid calls attempted; pix_created by creation day, pix_paid(_cents) by payment day
    totals: Object.fromEntries(["uploads", "classified", "rejected", "failed", "removed", "queued", "generated", "gen_units", "pix_created", "pix_paid", "pix_paid_cents", "switches", "shares"].map((k) => [k, sum(k)])),
    ...(await budgets(env)),
    spend: { estimate: true, usd: +(genUnits * GEN_COST_USD).toFixed(2), per_image_usd: GEN_COST_USD, gen_units: genUnits, note: "gen units × list price; not the OpenRouter invoice" },
    pix: { created: sum("pix_created"), paid: sum("pix_paid"), paid_brl: sum("pix_paid_cents") / 100 },
    // switches = before/after flips in the gallery (all time per photo); avg = switches per device that switched.
    switch_photos: swPhotos.results.map((p) => ({ ...p, avg: p.devices ? +(p.switches / p.devices).toFixed(1) : 0 })),
  };
}

// ---------- Pix donations (AbacatePay transparent charges) ----------

export const PIX_EXPIRES_S = 1800;

/** AbacatePay's HMAC key: public, the same for every account (docs.abacatepay.com/pages/notificacoes/seguranca). */
const ABACATEPAY_SIGNING_KEY =
  "t9dXRhHHo3yDEj5pVDYz0frf7q6bMKyMRmxxCPIPp3RCplBfXRxqlC6ZpiWmOqj4L63qEaeUOtrCI8P0VMUgo6iIga2ri9ogaHFs0WIIywSMg0q7RmBfybe1E5XJcfC4IW3alNqym0tXoAKkzvfEjZxV6bE0oG2zJrNNYmUCKZyV0KZ3JS8Votf9EAWWYdiDkMkpbMdPggfh1EqHlVkMiTady6jOR3hyzGEHrIz2Ret0xHKMbiqkr9HS1JhNHDX9";

const enc = new TextEncoder();
async function safeEqual(a: string, b: string) {
  // Compare digests: constant time regardless of where the strings differ, and of their lengths.
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(new Uint8Array(x), new Uint8Array(y));
}

/** HMAC-SHA256 of the raw body with AbacatePay's key, base64: what X-Webhook-Signature carries. */
export async function abacatepaySignature(raw: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(ABACATEPAY_SIGNING_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.sign("HMAC", key, enc.encode(raw))).toString("base64");
}

/**
 * Same scheme as builders-day: our secret in X-Webhook-Secret or ?webhookSecret= proves the origin;
 * X-Webhook-Signature proves the body is intact. Fails closed without the secret.
 */
export async function verifyAbacatepay(raw: string, req: Request, secret: string | undefined): Promise<boolean> {
  if (!secret) return false;
  const got = req.headers.get("x-webhook-secret") ?? new URL(req.url).searchParams.get("webhookSecret") ?? "";
  if (!(await safeEqual(got, secret))) return false;
  return safeEqual(req.headers.get("x-webhook-signature") ?? "", await abacatepaySignature(raw));
}

/**
 * A verified event. Only transparent.completed + PAID on a charge WE created counts (the account's webhooks
 * may also see other projects' charges: unknown ids are ignored, never inserted). Idempotent.
 */
export async function onPixEvent(env: Env, event: any): Promise<"paid" | "duplicate" | "ignored"> {
  // Every verified event, ignored ones too: proves AbacatePay can reach us (admin shows "último webhook").
  await env.DB.prepare(
    "INSERT INTO counters (k, n) VALUES ('pixhook:n', 1), ('pixhook:at', ?) ON CONFLICT(k) DO UPDATE SET n = CASE k WHEN 'pixhook:n' THEN n + 1 ELSE excluded.n END",
  )
    .bind(Date.now())
    .run();
  const t = event?.data?.transparent;
  if (event?.event !== "transparent.completed" || t?.status !== "PAID" || typeof t.id !== "string") return "ignored";
  const r = await env.DB.prepare("UPDATE donations SET status = 'paid', paid_at = ? WHERE id = ? AND status != 'paid'").bind(Date.now(), t.id).run();
  if (r.meta.changes > 0) return "paid";
  return (await env.DB.prepare("SELECT 1 FROM donations WHERE id = ?").bind(t.id).first()) ? "duplicate" : "ignored";
}

export const DONATION_STATUSES = ["pending", "paid", "expired"] as const;

/** Admin Pix view: rows (newest first) + totals over all donations (status filter only narrows the rows). */
export async function listDonations(
  env: Env,
  f: { status?: (typeof DONATION_STATUSES)[number]; include_test?: boolean; limit?: number; offset?: number } = {},
) {
  const test = f.include_test ? "" : "AND is_test = 0";
  const [rows, t, hook] = await Promise.all([
    env.DB.prepare(
      `SELECT id, amount_cents, status, created_at, paid_at, is_test FROM donations WHERE (?1 IS NULL OR status = ?1) ${test}
       ORDER BY created_at DESC LIMIT ?2 OFFSET ?3`,
    )
      .bind(f.status ?? null, Math.min(f.limit ?? 30, 100), f.offset ?? 0)
      .all<Record<string, any>>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS generated, COALESCE(SUM(status = 'paid'), 0) AS paid, COALESCE(SUM(status = 'pending'), 0) AS pending,
        COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_cents END), 0) AS paid_cents,
        COALESCE(SUM(CASE WHEN status = 'paid' AND ${DAY_SQL("paid_at")} = ?1 THEN amount_cents END), 0) AS paid_today_cents
       FROM donations WHERE 1 ${test}`,
    )
      .bind(dayKey())
      .first<{ generated: number; paid: number; pending: number; paid_cents: number; paid_today_cents: number }>(),
    env.DB.prepare("SELECT k, n FROM counters WHERE k IN ('pixhook:n', 'pixhook:at')").all<{ k: string; n: number }>(),
  ]);
  const h: Record<string, number> = Object.fromEntries(hook.results.map((r) => [r.k, r.n]));
  const { paid_cents, paid_today_cents, ...n } = t!;
  return {
    donations: rows.results,
    totals: {
      ...n,
      conversion_pct: n.generated ? +((n.paid / n.generated) * 100).toFixed(1) : 0,
      paid_brl: paid_cents / 100,
      paid_today_brl: paid_today_cents / 100,
    },
    webhook: { last_at: (h["pixhook:at"] ?? null) as number | null, count: h["pixhook:n"] ?? 0 }, // verified events received, ignored ones included
  };
}

// ---------- signed image links (MCP app <img> can't send the bearer header) ----------

async function hmac(env: Env, msg: string) {
  if (!env.ADMIN_TOKEN) return null;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.ADMIN_TOKEN), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg))).toString("base64url");
}

/** A 1h admin link to /img/:kind/:id. null when ADMIN_TOKEN (the signing key) is unset. */
export async function signedImg(env: Env, origin: string, kind: "o" | "g", id: string, ttl = 3600_000) {
  const exp = Date.now() + ttl;
  const sig = await hmac(env, `${kind}/${id}/${exp}`);
  return sig ? `${origin}/img/${kind}/${id}?exp=${exp}&sig=${sig}` : null;
}

export async function validImgSig(env: Env, kind: string, id: string, exp: string | undefined, sig: string | undefined) {
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  const want = await hmac(env, `${kind}/${id}/${exp}`);
  if (!want || want.length !== sig.length) return false;
  const e = new TextEncoder();
  return crypto.subtle.timingSafeEqual(e.encode(want), e.encode(sig));
}
