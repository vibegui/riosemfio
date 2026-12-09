import { expect, test } from "bun:test";
import { dayKey, eligible, findImage, parseScores, sniffImage } from "../src/core";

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

test("parseScores tolerates prose and clamps", () => {
  const s = parseScores('Sure! {"is_rio": true, "ok": true, "wires": 14, "chaos": "7", "beauty": 8, "caption": "Lapa"}');
  expect(s).toEqual({ is_rio: true, ok: true, wires: 10, chaos: 7, beauty: 8, caption: "Lapa" });
  expect(eligible(s!)).toBe(true);
  expect(eligible({ ...s!, ok: false })).toBe(false);
  expect(parseScores("no json here")).toBeNull();
  expect(parseScores({ is_rio: true })).toBeNull();
});

test("findImage reads the OpenRouter image data URL", () => {
  const data = "iVBORw0KGgo" + "A".repeat(200);
  const res = (url: string) => ({ choices: [{ message: { content: "ok", images: [{ type: "image_url", image_url: { url } }] } }] });
  expect(findImage(res(`data:image/png;base64,${data}`))).toEqual({ data, mime: "image/png" });
  expect(findImage(res("https://example.com/x.png"))).toBeNull();
  expect(findImage({ choices: [{ message: { content: "sorry, can't" } }] })).toBeNull();
  expect(findImage(null)).toBeNull();
});
