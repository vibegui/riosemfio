import { expect, test } from "bun:test";
import worker from "../src/index";
import { galleryQuery } from "../src/core";
import { fakeD1 } from "./helpers";

const ctx = { waitUntil() {}, passThroughOnException() {} } as any;
const ok = { limit: async () => ({ success: true }) };
const CID = "11111111-2222-4333-8444-555555555555";

function env() {
  const DB = fakeD1();
  const add = (id: string, at: number, extra = "") =>
    DB.raw.exec(`INSERT INTO photos (id, r2_key, mime, created_at, ip_hash, status, generated_at${extra ? ", is_test" : ""})
      VALUES ('${id}', 'o/${id}', 'image/jpeg', 0, 'h', 'generated', ${at}${extra})`);
  for (let i = 1; i <= 30; i++) add(`p${String(i).padStart(2, "0")}`, i % 10 === 0 ? 500 : i * 10); // p10/p20/p30 tie on generated_at
  add("t1", 9999, ", 1");
  DB.raw.exec("INSERT INTO photos (id, r2_key, mime, created_at, ip_hash, status) VALUES ('q1', 'o/q1', 'image/jpeg', 0, 'h', 'queued')");
  return { DB, LIKE_LIMIT: ok, DAILY_GEN_CAP: "20" } as any;
}

const get = async (e: any, qs: string) => (await (await worker.fetch(new Request(`https://riosemfio.com/api/gallery?${qs}`), e, ctx)).json()) as any;
const like = (e: any, id: string, body: unknown, headers: Record<string, string> = {}) =>
  worker.fetch(
    new Request(`https://riosemfio.com/api/like/${id}`, {
      method: "POST",
      headers: { origin: "https://riosemfio.com", "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    e,
    ctx,
  );

async function walk(e: any, sort: string, limit = 7) {
  const ids: string[] = [];
  let cursor = "";
  for (let page = 0; page < 20; page++) {
    const r = await get(e, `sort=${sort}&limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`);
    ids.push(...r.photos.map((p: any) => p.id));
    if (!r.next) break;
    cursor = r.next;
  }
  return ids;
}

test("limit defaults to 12 and caps at 24", () => {
  expect(galleryQuery(undefined, undefined, undefined).limit).toBe(12);
  expect(galleryQuery("recent", null, "999").limit).toBe(24);
  expect(galleryQuery("recent", "garbage; DROP", "0").args).toEqual([13]);
});

test("recent: pages cover every public photo once, newest first, ties by id", async () => {
  const ids = await walk(env(), "recent");
  expect(ids.length).toBe(30);
  expect(new Set(ids).size).toBe(30);
  expect(ids.slice(0, 3)).toEqual(["p30", "p20", "p10"]);
  expect(ids).not.toContain("t1");
  expect(ids).not.toContain("q1");
});

test("like is idempotent, counts once per device, and drives sort=likes", async () => {
  const e = env();
  for (let i = 0; i < 3; i++) expect(await (await like(e, "p05", { client_id: CID, liked: true })).json()).toEqual({ liked: true, count: 1 });
  expect(await (await like(e, "p05", { client_id: "aaaaaaaa-2222-4333-8444-555555555555", liked: true })).json()).toMatchObject({ count: 2 });
  await like(e, "p07", { client_id: CID, liked: true });

  const ids = await walk(e, "likes", 5);
  expect(ids.length).toBe(30);
  expect(new Set(ids).size).toBe(30);
  expect(ids.slice(0, 5)).toEqual(["p05", "p07", "p30", "p20", "p10"]);
  expect((await get(e, "sort=likes&limit=1")).photos[0]).toMatchObject({ id: "p05", like_count: 2 });

  expect(await (await like(e, "p05", { client_id: CID, liked: false })).json()).toEqual({ liked: false, count: 1 });
  expect(await (await like(e, "p05", { client_id: CID, liked: false })).json()).toEqual({ liked: false, count: 1 });
});

test("like validation: origin, body, photo visibility, test header is a dry run", async () => {
  const e = env();
  const noOrigin = await worker.fetch(new Request("https://riosemfio.com/api/like/p01", { method: "POST", body: "{}" }), e, ctx);
  expect(noOrigin.status).toBe(403);
  expect((await like(e, "p01", { client_id: "nope", liked: true })).status).toBe(400);
  expect((await like(e, "p01", { client_id: CID, liked: "yes" })).status).toBe(400);
  expect((await like(e, "t1", { client_id: CID, liked: true })).status).toBe(404);
  expect((await like(e, "q1", { client_id: CID, liked: true })).status).toBe(404);
  expect(await (await like(e, "p01", { client_id: CID, liked: true }, { "x-riosemfio-test": "1" })).json()).toEqual({ liked: true, count: 0, test: true });
  expect(e.DB.raw.query("SELECT COUNT(*) AS n FROM likes").get().n).toBe(0);
  const limited = { ...e, LIKE_LIMIT: { limit: async () => ({ success: false }) } };
  expect((await like(limited, "p01", { client_id: CID, liked: true })).status).toBe(429);
});

test("wires: 'mais fios' pages cover every public photo once, most wires first", async () => {
  const e = env();
  e.DB.raw.exec("UPDATE photos SET score_wires = 9 WHERE id = 'p03'");
  e.DB.raw.exec("UPDATE photos SET score_wires = 7 WHERE id IN ('p11', 'p12')");
  const ids = await walk(e, "wires", 5);
  expect(ids.length).toBe(30);
  expect(new Set(ids).size).toBe(30);
  expect(ids.slice(0, 3)).toEqual(["p03", "p12", "p11"]);
});
