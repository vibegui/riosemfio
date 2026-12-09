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

const clamp = (n: unknown) => Math.max(0, Math.min(10, Math.round(Number(n) || 0)));

/** Parse the vision model's answer. Accepts an object or text containing one JSON object. */
export function parseScores(raw: unknown): Scores | null {
  let o: any = raw;
  if (typeof raw === "string") {
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      o = JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
  if (!o || typeof o !== "object" || !("wires" in o)) return null;
  return {
    is_rio: o.is_rio === true || o.is_rio === "true",
    ok: o.ok === true || o.ok === "true",
    wires: clamp(o.wires),
    chaos: clamp(o.chaos),
    beauty: clamp(o.beauty),
    caption: String(o.caption ?? "").slice(0, 140),
  };
}

/** A photo is worth generating only if it is Rio, safe, and has wires to remove. */
export function eligible(s: Scores): boolean {
  return s.is_rio && s.ok && s.wires >= 4;
}

/** Admin debug: one line saying why a photo is (not) a generation candidate, per eligible() and RANK_SQL. */
export function why(p: { status: string; is_rio: number | null; ok: number | null; score_wires: number | null; score_chaos: number | null; score_beauty: number | null; error?: string | null }): string {
  if (p.status === "removed") return "removida pelo admin";
  if (p.status === "generated") return "já gerada";
  if (p.score_wires == null) return p.status === "failed" ? `falhou: ${p.error ?? "?"}` : "ainda não avaliada";
  if (!p.is_rio) return "não parece Rio";
  if (!p.ok) return "não é segura (rosto, texto, nudez ou violência)";
  if (p.score_wires < 4) return `poucos fios (${p.score_wires}/10, precisa ≥ 4)`;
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

export const CLASSIFY_PROMPT = `You judge street photos for a project that imagines Rio de Janeiro without exposed electrical wires.
Answer ONLY one JSON object:
{"is_rio": bool, "ok": bool, "wires": 0-10, "chaos": 0-10, "beauty": 0-10, "caption": "short Portuguese caption"}
- is_rio: plausibly an outdoor urban scene in Rio de Janeiro (streets, favelas, Centro, Zona Sul/Norte, beaches with city behind).
- ok: false if it shows nudity, violence, a person's face as the main subject, documents, screenshots, memes or text-heavy images.
- wires: how much exposed overhead electrical/telecom wiring is visible (0 none, 10 a tangled mess dominating the sky).
- chaos: overall visual clutter (signs, wires, improvised structures, trash).
- beauty: how striking, photogenic or iconic the photo is.`;

export const GENERATE_PROMPT = `Edit this exact photo of Rio de Janeiro. Keep the same camera angle, framing, light, weather, people, buildings and landmarks.
Remove every exposed overhead electrical and telecom wire, tangled cable and improvised connection, as if all wiring were buried underground.
Then add only credible, modest urban improvements a good city government could build: clean sidewalks, restored facades, tidy signage, street trees, working street lights, organized trash bins.
Do not change the identity of the place, do not add skyscrapers, do not make it look like Europe. It must still clearly be Rio: tropical, colorful, alive. A "Zurique Tropical".
Photorealistic, same resolution and aspect ratio as the input.`;
