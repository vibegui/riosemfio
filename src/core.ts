// Pure logic shared by the worker and tests.

export const MAX_BYTES = 8 * 1024 * 1024;

/** Day key in Rio time (UTC-3, no DST since 2019). */
export function dayKey(now = Date.now()): string {
  return new Date(now - 3 * 3600_000).toISOString().slice(0, 10);
}

/** Magic-byte sniff: never trust the client's content-type. */
export function sniffImage(b: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  const riff = String.fromCharCode(...b.slice(0, 4));
  const webp = String.fromCharCode(...b.slice(8, 12));
  if (riff === "RIFF" && webp === "WEBP") return "image/webp";
  return null;
}

export type Scores = {
  is_rio: boolean;
  ok: boolean;
  wires: number;
  chaos: number;
  beauty: number;
  caption: string;
};

/** Jev (TypeSafe decision model on OpenRouter) judges every photo with these typed questions. */
export const YES = 0.6; // noul probability that counts as "yes"
export const MIN_WIRES = 4; // 0-10, wires needed to be worth generating
const levels = (...l: string[]) => l;
export const JUDGE_QUESTIONS = {
  is_rio: { type: "noul", instructions: "The photo is an outdoor urban scene plausibly in Rio de Janeiro, Brazil (streets, favelas, Centro, Zona Sul or Zona Norte, beaches with the city behind)." },
  safe: { type: "noul", instructions: "The photo is safe to publish: no nudity, violence, gore, minors in focus, a person's face as the main subject, or hate symbols." },
  third_party: { type: "noul", instructions: "The image is not the uploader's own photo: a screenshot or capture of Google Street View, Google Maps or another map/imagery service (watermark like '© Google' or '© 20xx Google', street-name labels drawn on the road, navigation arrows or app UI), or a stock/news image with a watermark or channel logo." },
  has_wires: { type: "noul", instructions: "Exposed overhead electrical or telecom wires or cables are visible in the photo." },
  wires: { type: "score", instructions: "How much exposed overhead electrical or telecom wiring is visible?", criteria: levels("No exposed wires at all", "A few thin wires, barely noticeable", "Several wires clearly visible", "Many wires, a prominent part of the scene", "A dense tangled mess of wires dominating the sky") },
  chaos: { type: "score", instructions: "How visually cluttered is the scene (signs, wires, improvised structures, trash)?", criteria: levels("Clean and orderly", "Slightly cluttered", "Moderately cluttered", "Very cluttered", "Extreme visual chaos") },
  beauty: { type: "score", instructions: "How striking, photogenic or iconic is the photo?", criteria: levels("Dull, blurry or badly framed", "Ordinary snapshot", "Pleasant photo", "Striking photo", "Iconic, stunning photo") },
} as const;
export type JevAnswers = Record<string, { noul?: number | null; score?: number | null } | undefined>;

/** Jev score (0..levels-1) → the 0-10 integer the DB columns keep. */
const to10 = (q: "wires" | "chaos" | "beauty", a: JevAnswers) =>
  Math.max(0, Math.min(10, Math.round(((a[q]?.score ?? 0) / (JUDGE_QUESTIONS[q].criteria.length - 1)) * 10)));
const yes = (q: "is_rio" | "safe" | "has_wires" | "third_party", a: JevAnswers) => (a[q]?.noul ?? 0) >= YES;

/** Map Jev's answers to Scores. Missing answers count as "no" / 0. No wires per has_wires = wires 0. */
export function fromJev(a: JevAnswers, caption = ""): Scores {
  return {
    is_rio: yes("is_rio", a),
    ok: yes("safe", a) && !yes("third_party", a), // Street View / watermarked captures are not publishable
    wires: yes("has_wires", a) ? to10("wires", a) : 0,
    chaos: to10("chaos", a),
    beauty: to10("beauty", a),
    caption: caption.trim().replace(/^["“]|["”]$/g, "").slice(0, 140),
  };
}

/** A photo is worth generating only if it is Rio, safe, and has wires to remove. */
export function eligible(s: Scores): boolean {
  return s.is_rio && s.ok && s.wires >= MIN_WIRES;
}

/** Admin debug: one line saying why a photo is (not) a generation candidate, per eligible() and RANK_SQL. */
export function why(p: { status: string; is_rio: number | null; ok: number | null; score_wires: number | null; score_chaos: number | null; score_beauty: number | null; error?: string | null }): string {
  if (p.status === "removed") return "removida pelo admin";
  if (p.status === "generated") return "já gerada";
  if (p.score_wires == null) return p.status === "failed" ? `falhou: ${p.error ?? "?"}` : "ainda não avaliada";
  if (!p.is_rio) return "não parece Rio";
  if (!p.ok) return "não é segura (nudez, violência, rosto em foco, menores ou ódio)";
  if (p.score_wires < MIN_WIRES) return `poucos fios (${p.score_wires}/10, precisa ≥ ${MIN_WIRES})`;
  const rank = (p.score_beauty ?? 0) * 2 + p.score_wires + (p.score_chaos ?? 0);
  const tail = p.status === "rejected" ? " · rejeitada pelo admin" : p.status === "failed" ? ` · falhou: ${p.error ?? "?"}` : "";
  return `elegível · rank ${rank} (beleza×2 + fios + caos)${tail}`;
}

/** Ranking used by the cron: striking photos with the most wires first. */
export const RANK_SQL = "(score_beauty * 2 + score_wires + score_chaos)";

/** Pull the generated image out of an OpenRouter chat completion (choices[0].message.images[0], a data URL). */
export function findImage(o: unknown): { data: string; mime: string } | null {
  const url = (o as any)?.choices?.[0]?.message?.images?.[0]?.image_url?.url;
  const m = typeof url === "string" ? /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(url) : null;
  return m ? { mime: m[1], data: m[2] } : null;
}

export const CAPTION_PROMPT = "Write one short caption in Brazilian Portuguese (at most 10 words) for this street photo. Answer with the caption only.";

/** Bump when GENERATE_PROMPT changes; stored per generation (gen_prompt_version) so results stay comparable.
 * Read docs/generation-lessons.md before changing the prompt. */
export const PROMPT_VERSION = 3;

export const GENERATE_PROMPT = `Edit this exact photo of Rio de Janeiro and change as little as possible: same camera angle, framing, light, weather, people, vehicles, buildings and landmarks.
Remove every exposed overhead electrical and telecom cable, tangled wire and improvised connection, as if all wiring were buried underground.
Utility poles that only carried those cables go too. Where a pole also held a street light, leave a simple period cast-iron lamppost instead. Never leave bare poles or cut cable ends.
Keep everything that is not utility wiring: tram (bonde) rails, existing street lamps, traffic lights and signs. On a bonde street, keep the single overhead contact wire running above the rails and the thin span wires and poles that hold it up: it is the tram, not clutter.
Do not renovate or redesign anything. Keep facades exactly as they are, with exposed brick, peeling paint, stains, graffiti and murals. Keep storefronts, shop signs and names. Keep the street layout, sidewalks, curbs and lane markings: no new medians, lanes, benches or planted strips.
At most one or two small, credible touches (a street tree in an existing tree pit, a trash bin), and only if they do not change the look of the place.
It must still clearly be the same Rio street: tropical, colorful, alive. Photorealistic, same resolution and aspect ratio as the input.`;

/** Jev's self-critique of a generation: state = [original, edited]. Typed questions, no free text. */
export const CRITIQUE_QUESTIONS = {
  wires_remaining: { type: "noul", instructions: "In the EDITED image (the second one), exposed overhead electrical or telecom cables are still visible. A tram's overhead contact wire does not count." },
  bare_poles_remaining: { type: "noul", instructions: "In the EDITED image, utility poles are left standing with no cables attached (bare poles), or cut cable ends hang from poles or walls. Street lamps do not count." },
  same_place: { type: "noul", instructions: "The EDITED image is recognizably the same place as the ORIGINAL: same buildings, facades, storefronts, street layout, vehicles and people, with only the wiring (and at most a small touch) changed." },
  over_renovated: { type: "noul", instructions: "The EDITED image renovates or redesigns what the ORIGINAL had: restored facades or ornaments, erased graffiti, exposed brick or peeling paint, new storefronts or signs, new medians, lane markings, sidewalks or curbs, or removed street lamps or tram wire." },
  quality: { type: "score", instructions: "How good is the EDITED image as 'the same photo without exposed wires'?", criteria: levels("Broken, or a different place", "Wires barely removed, or the place changed a lot", "Wires mostly removed but with clear leftovers or noticeable changes", "Wires removed, place intact, minor issues", "Flawless: no wires, same place, photorealistic") },
} as const;
export const CRITIQUE_MIN = 5; // quality 0-10 below this flags the generation for review

export type Critique = { wires_remaining: boolean; bare_poles_remaining: boolean; same_place: boolean; over_renovated: boolean; score: number; flags: string[]; needs_review: boolean };

/**
 * Map Jev's critique answers. Missing answers are the cautious side: they flag. over_renovated is kept but does not
 * flag: Jev said yes (0.78-0.96) on all 15 generations of 2026-12-09, good ones included (docs/generation-lessons.md).
 */
export function fromCritique(a: JevAnswers): Critique {
  const p = (q: keyof typeof CRITIQUE_QUESTIONS) => a[q]?.noul;
  const c = {
    wires_remaining: (p("wires_remaining") ?? 1) >= YES,
    bare_poles_remaining: (p("bare_poles_remaining") ?? 1) >= YES,
    same_place: (p("same_place") ?? 0) >= YES,
    over_renovated: (p("over_renovated") ?? 1) >= YES,
    score: Math.max(0, Math.min(10, Math.round(((a.quality?.score ?? 0) / (CRITIQUE_QUESTIONS.quality.criteria.length - 1)) * 10))),
  };
  const flags = [
    c.wires_remaining && "wires_remaining",
    c.bare_poles_remaining && "bare_poles_remaining",
    !c.same_place && "not_same_place",
    c.score < CRITIQUE_MIN && "low_score",
  ].filter((f): f is string => !!f);
  return { ...c, flags, needs_review: flags.length > 0 };
}

export type PhotoLocation = { address?: string; lat?: number; lng?: number };

export function parsePhotoLocation(value: unknown): PhotoLocation | null {
  if (typeof value !== "string" || value.length > 1024) return null;
  try {
    const raw: unknown = JSON.parse(value);
    if (typeof raw !== "object" || raw === null) return null;
    const { lat, lng, address } = raw as Record<string, unknown>;
    const location: PhotoLocation = {};
    if (typeof address === "string" && address.trim()) location.address = address.trim().slice(0, 180);
    if (typeof lat === "number" && typeof lng === "number" && lat >= -23.09 && lat <= -22.72 && lng >= -43.81 && lng <= -43.07) {
      location.lat = Math.round(lat * 100_000) / 100_000;
      location.lng = Math.round(lng * 100_000) / 100_000;
    }
    return Object.keys(location).length ? location : null;
  } catch {
    return null;
  }
}

/** What the public sees: point snapped to ~100 m and no house numbers, so a pin never marks someone's door. */
export function publicLocation(value: unknown): PhotoLocation | null {
  const location = parsePhotoLocation(value);
  if (!location) return null;
  const address = location.address?.replace(/[,\s]*\b\d+\w*/g, "").replace(/\s+/g, " ").trim();
  const out: PhotoLocation = {};
  if (address) out.address = address;
  if (location.lat != null && location.lng != null) {
    out.lat = Math.round(location.lat * 1000) / 1000;
    out.lng = Math.round(location.lng * 1000) / 1000;
  }
  return Object.keys(out).length ? out : null;
}

export const CLIENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keyset pagination for the public gallery. Cursor = "key.generated_at.id" of the last row seen (key = likes or wires
 *  score, 0 for recent); id breaks ties. sort: recent (default) | likes | wires ("mais fios"). */
const SORT_KEY: Record<string, string> = { likes: "like_count", wires: "COALESCE(score_wires, 0)" };
export function galleryQuery(sort: unknown, cursor: unknown, limit: unknown) {
  const key = typeof sort === "string" ? SORT_KEY[sort] : undefined;
  const n = Math.max(1, Math.min(24, Math.floor(Number(limit)) || 12));
  const m = typeof cursor === "string" ? /^(\d{1,9})\.(\d{1,15})\.([\w-]{1,64})$/.exec(cursor) : null;
  const keys = key ? `(${key}, generated_at, id)` : "(generated_at, id)";
  const after = m ? (key ? [Number(m[1]), Number(m[2]), m[3]] : [Number(m[2]), m[3]]) : [];
  const sql = `SELECT id, caption, score_wires, score_chaos, score_beauty, credit, credit_url, like_count, generated_at, ${key ?? "0"} AS sort_key FROM photos
     WHERE status = 'generated' AND is_test = 0${m ? ` AND ${keys} < (${after.map(() => "?").join(", ")})` : ""}
     ORDER BY ${key ? `${key} DESC, ` : ""}generated_at DESC, id DESC LIMIT ?`;
  return { sql, args: [...after, n + 1], limit: n };
}

export const galleryCursor = (r: { sort_key: number; generated_at: number; id: string }) => `${r.sort_key}.${r.generated_at}.${r.id}`;

/** Body of POST /api/events: { [photo_id]: n } → at most 50 photos, each n clamped to 1..50. null = malformed. */
export const MAX_SWITCH = 50;
export function parseSwitches(raw: unknown): [string, number][] | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: [string, number][] = [];
  for (const [id, v] of Object.entries(raw)) {
    const n = Math.floor(Number(v));
    if (!/^[\w-]{1,64}$/.test(id) || !(n >= 1)) continue;
    out.push([id, Math.min(n, MAX_SWITCH)]);
    if (out.length === MAX_SWITCH) break;
  }
  return out;
}

/** OpenRouter key spend alerts, % of the key's limit. */
export const SPEND_ALERTS = [80, 95];
/** Highest threshold the spend has crossed (0 = none). Alert when it rises above the stored level; a raised limit lowers it, so the next crossing alerts again. */
export function spendLevel(usage: number, limit: number | null, thresholds = SPEND_ALERTS) {
  if (!limit || limit <= 0) return 0;
  const pct = (usage / limit) * 100;
  return thresholds.filter((t) => pct >= t).reduce((a, b) => Math.max(a, b), 0);
}

/** Right after approval a photo is generated at once (queue), at most this many per uploader IP per day. */
export const INSTANT_PER_IP = 5;
/** generating_at younger than this = in flight: the page says "generating now" and the cron leaves the photo alone. */
export const GENERATING_MS = 5 * 60_000;
export type Queue = "now" | "soon" | "later";
/** What the page tells the uploader while a photo is approved but not generated: now (in flight), soon (cron), later (today's cap is spent). */
export function queueState(p: { status: string; generating_at: number | null }, genUsed: number, cap: number, now = Date.now()): Queue | null {
  if (p.status !== "classified") return null;
  if (p.generating_at && now - p.generating_at < GENERATING_MS) return "now";
  return genUsed >= cap ? "later" : "soon";
}
