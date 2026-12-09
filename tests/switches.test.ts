import { expect, test } from "bun:test";
import worker from "../src/index";
import { parseSwitches } from "../src/core";
import { analytics } from "../src/ops";
import { fakeD1 } from "./helpers";

const ctx = { waitUntil() {}, passThroughOnException() {} } as any;
const CID = "11111111-2222-4333-8444-555555555555";
const CID2 = "21111111-2222-4333-8444-555555555555";

function env() {
  const DB = fakeD1();
  DB.raw.exec(`INSERT INTO photos (id, r2_key, mime, created_at, ip_hash, status, is_test, like_count) VALUES
    ('a', 'o/a', 'image/jpeg', 0, 'h', 'generated', 0, 3), ('b', 'o/b', 'image/jpeg', 0, 'h', 'generated', 0, 0),
    ('t', 'o/t', 'image/jpeg', 0, 'h', 'generated', 1, 0), ('q', 'o/q', 'image/jpeg', 0, 'h', 'queued', 0, 0)`);
  return { DB, LIKE_LIMIT: { limit: async () => ({ success: true }) }, DAILY_GEN_CAP: "20", DAILY_UPLOAD_CAP: "500" } as any;
}
const send = (e: any, body: unknown, headers: Record<string, string> = { origin: "https://riosemfio.com" }) =>
  worker.fetch(new Request("https://riosemfio.com/api/events", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), e, ctx);
const rows = (e: any) => e.DB.raw.query("SELECT photo_id, switches FROM switch_daily ORDER BY photo_id").all();

test("parseSwitches: clamps n to 50, at most 50 photos, drops junk", () => {
  expect(parseSwitches(null)).toBeNull();
  expect(parseSwitches([1])).toBeNull();
  expect(parseSwitches({ a: 999, b: 0, c: -1, "x y": 2, d: "3" })).toEqual([["a", 50], ["d", 3]]);
  expect(parseSwitches(Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`p${i}`, 1])))!.length).toBe(50);
});

test("events: origin + body checked, test header validates without writing, only public photos count", async () => {
  const e = env();
  expect((await send(e, { client_id: CID, switches: { a: 1 } }, {})).status).toBe(403);
  expect((await send(e, { client_id: "nope", switches: { a: 1 } })).status).toBe(400);
  const t = await send(e, { client_id: CID, switches: { a: 2, t: 1 } }, { origin: "https://riosemfio.com", "x-riosemfio-test": "1" });
  expect(await t.json()).toEqual({ accepted: 1, test: true });
  expect(rows(e)).toEqual([]);

  expect(await (await send(e, { client_id: CID, switches: { a: 3, b: 1, t: 5, q: 5, zz: 5 } })).json()).toEqual({ accepted: 2 });
  await send(e, { client_id: CID, switches: { a: 2 } });
  await send(e, { client_id: CID2, switches: { a: 999 } });
  expect(rows(e)).toEqual([{ photo_id: "a", switches: 55 }, { photo_id: "b", switches: 1 }]);

  const a = await analytics(e);
  expect(a.totals.switches).toBe(56);
  expect(a.series.at(-1)!.switches).toBe(56);
  expect(a.switch_photos).toEqual([
    { id: "a", switches: 55, devices: 2, caption: null, likes: 3, avg: 27.5 },
    { id: "b", switches: 1, devices: 1, caption: null, likes: 0, avg: 1 },
  ]);
});
