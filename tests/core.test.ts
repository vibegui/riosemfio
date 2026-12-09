import { expect, test } from "bun:test";
import { GENERATE_PROMPT, MIN_WIRES, PROMPT_VERSION, dayKey, eligible, findImage, fromCritique, fromJev, sniffImage } from "../src/core";

test("dayKey uses Rio time", () => {
  expect(dayKey(Date.UTC(2026, 11, 10, 2, 0))).toBe("2026-12-09"); // 23h in Rio
  expect(dayKey(Date.UTC(2026, 11, 10, 4, 0))).toBe("2026-12-10");
});

test("sniffImage by magic bytes", () => {
  const pad = (a: number[]) => new Uint8Array([...a, ...Array(12).fill(0)]);
  expect(sniffImage(pad([0xff, 0xd8, 0xff]))).toBe("image/jpeg");
  expect(sniffImage(pad([0x89, 0x50, 0x4e, 0x47]))).toBe("image/png");
  expect(sniffImage(new TextEncoder().encode("RIFF0000WEBPVP8 "))).toBe("image/webp");
  expect(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
});

test("fromJev maps probabilities and 0-4 scores to booleans and 0-10", () => {
  const a = { is_rio: { noul: 0.96 }, safe: { noul: 0.89 }, has_wires: { noul: 0.99 }, wires: { score: 3.15 }, chaos: { score: 2.83 }, beauty: { score: 1.83 } };
  const s = fromJev(a, ' "Fios na Lapa" ');
  expect(s).toEqual({ is_rio: true, ok: true, wires: 8, chaos: 7, beauty: 5, caption: "Fios na Lapa" });
  expect(eligible(s)).toBe(true);
  expect(eligible(fromJev({ ...a, safe: { noul: 0.59 } }))).toBe(false); // below YES
  expect(eligible(fromJev({ ...a, is_rio: { noul: 0.05 } }))).toBe(false);
  expect(fromJev({ ...a, has_wires: { noul: 0.1 } }).wires).toBe(0); // no wires wins over the score
  expect(fromJev({ ...a, wires: { score: 1.2 } }).wires).toBeLessThan(MIN_WIRES);
  expect(fromJev({ wires: { score: 99 }, has_wires: { noul: 1 } }).wires).toBe(10); // clamped
  expect(fromJev({})).toEqual({ is_rio: false, ok: false, wires: 0, chaos: 0, beauty: 0, caption: "" });
});

test("findImage reads the OpenRouter image data URL", () => {
  const data = "iVBORw0KGgo" + "A".repeat(200);
  const res = (url: string) => ({ choices: [{ message: { content: "ok", images: [{ type: "image_url", image_url: { url } }] } }] });
  expect(findImage(res(`data:image/png;base64,${data}`))).toEqual({ data, mime: "image/png" });
  expect(findImage(res("https://example.com/x.png"))).toBeNull();
  expect(findImage({ choices: [{ message: { content: "sorry, can't" } }] })).toBeNull();
  expect(findImage(null)).toBeNull();
});

test("prompt v2: versioned, encodes the lessons, no Zurique", () => {
  expect(PROMPT_VERSION).toBe(3);
  expect(GENERATE_PROMPT).not.toMatch(/zuri/i);
  for (const rule of [/bare poles/, /bonde/, /contact wire/, /street lamps/, /graffiti/, /no new medians/]) expect(GENERATE_PROMPT).toMatch(rule);
});

test("fromCritique flags leftovers, a changed place, over-renovation and low scores; missing answers flag", () => {
  const good = { wires_remaining: { noul: 0.1 }, bare_poles_remaining: { noul: 0.2 }, same_place: { noul: 0.95 }, over_renovated: { noul: 0.1 }, quality: { score: 3.2 } };
  expect(fromCritique(good)).toEqual({ wires_remaining: false, bare_poles_remaining: false, same_place: true, over_renovated: false, score: 8, flags: [], needs_review: false });
  expect(fromCritique({ ...good, bare_poles_remaining: { noul: 0.8 } }).flags).toEqual(["bare_poles_remaining"]);
  expect(fromCritique({ ...good, same_place: { noul: 0.3 }, over_renovated: { noul: 0.9 } }).flags).toEqual(["not_same_place"]); // over_renovated: stored, never flags
  expect(fromCritique({ ...good, over_renovated: { noul: 0.99 } })).toMatchObject({ over_renovated: true, needs_review: false });
  expect(fromCritique({ ...good, quality: { score: 1.5 } }).flags).toEqual(["low_score"]); // 3.75 → 4 < 5
  expect(fromCritique({ ...good, quality: { score: 2 } }).needs_review).toBe(false); // 5 is enough
  expect(fromCritique({}).flags).toEqual(["wires_remaining", "bare_poles_remaining", "not_same_place", "low_score"]);
});

test("Street View / watermarked captures are not publishable even if safe", () => {
  const base = { is_rio: { noul: 0.9 }, safe: { noul: 0.95 }, has_wires: { noul: 0.9 }, wires: { score: 4 }, chaos: { score: 2 }, beauty: { score: 2 } };
  expect(fromJev({ ...base, third_party: { noul: 0.2 } }).ok).toBe(true);
  expect(fromJev({ ...base, third_party: { noul: 0.85 } }).ok).toBe(false);
  expect(eligible(fromJev({ ...base, third_party: { noul: 0.85 } }))).toBe(false);
});
