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
  has_wires: { type: "noul", instructions: "Exposed overhead electrical or telecom wires or cables are visible in the photo." },
  wires: { type: "score", instructions: "How much exposed overhead electrical or telecom wiring is visible?", criteria: levels("No exposed wires at all", "A few thin wires, barely noticeable", "Several wires clearly visible", "Many wires, a prominent part of the scene", "A dense tangled mess of wires dominating the sky") },
  chaos: { type: "score", instructions: "How visually cluttered is the scene (signs, wires, improvised structures, trash)?", criteria: levels("Clean and orderly", "Slightly cluttered", "Moderately cluttered", "Very cluttered", "Extreme visual chaos") },
  beauty: { type: "score", instructions: "How striking, photogenic or iconic is the photo?", criteria: levels("Dull, blurry or badly framed", "Ordinary snapshot", "Pleasant photo", "Striking photo", "Iconic, stunning photo") },
} as const;
export type JevAnswers = Record<string, { noul?: number | null; score?: number | null } | undefined>;

/** Jev score (0..levels-1) → the 0-10 integer the DB columns keep. */
const to10 = (q: "wires" | "chaos" | "beauty", a: JevAnswers) =>
  Math.max(0, Math.min(10, Math.round(((a[q]?.score ?? 0) / (JUDGE_QUESTIONS[q].criteria.length - 1)) * 10)));
const yes = (q: "is_rio" | "safe" | "has_wires", a: JevAnswers) => (a[q]?.noul ?? 0) >= YES;

/** Map Jev's answers to Scores. Missing answers count as "no" / 0. No wires per has_wires = wires 0. */
export function fromJev(a: JevAnswers, caption = ""): Scores {
  return {
    is_rio: yes("is_rio", a),
    ok: yes("safe", a),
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

export const GENERATE_PROMPT = `Edit this exact photo of Rio de Janeiro. Keep the same camera angle, framing, light, weather, people, buildings and landmarks.
Remove every exposed overhead electrical and telecom wire, tangled cable and improvised connection, as if all wiring were buried underground.
Then add only credible, modest urban improvements a good city government could build: clean sidewalks, restored facades, tidy signage, street trees, working street lights, organized trash bins.
Do not change the identity of the place, do not add skyscrapers, do not make it look like Europe. It must still clearly be Rio: tropical, colorful, alive. A "Zurique Tropical".
Photorealistic, same resolution and aspect ratio as the input.`;
