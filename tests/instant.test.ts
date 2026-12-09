import { afterEach, expect, test } from "bun:test";
import worker from "../src/index";
import { GENERATING_MS, INSTANT_PER_IP, dayKey, queueState } from "../src/core";
import { classifyAndQueue, tick } from "../src/ops";
import { fakeD1, fakeR2 } from "./helpers";

const ctx = { waitUntil() {}, passThroughOnException() {} } as any;
const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));

const IMAGES = { input: () => ({ transform: () => ({ output: async () => ({ response: () => new Response("jpg") }) }) }) };
const AI = { run: async () => ({ response: "Rua com fios" }) };
const ELIGIBLE = { is_rio: { noul: 0.9 }, safe: { noul: 0.9 }, third_party: { noul: 0.1 }, has_wires: { noul: 0.9 }, wires: { score: 4 }, chaos: { score: 2 }, beauty: { score: 2 } };

function setup(extra: object = {}) {
  const DB = fakeD1();
  const PHOTOS = fakeR2();
  const sent: string[] = [];
  const GEN_QUEUE = { send: async (m: { id: string }) => void sent.push(m.id) };
  const env = { DB, PHOTOS, IMAGES, AI, GEN_QUEUE, OPENROUTER_API_KEY: "k", DAILY_GEN_CAP: "20", GEN_PER_CRON: "3", ...extra } as any;
  const add = (id: string, ip = "h", isTest = 0, status = "queued", generatingAt: number | null = null) => {
    DB.raw.run("INSERT INTO photos (id, r2_key, mime, created_at, ip_hash, is_test, status, generating_at) VALUES (?, ?, 'image/jpeg', 0, ?, ?, ?, ?)", [
      id, `o/${id}`, ip, isTest, status, generatingAt,
    ]);
    PHOTOS.store.set(`o/${id}`, new Uint8Array([1, 2, 3]));
  };
  return { env, DB, PHOTOS, sent, add };
}
const jev = () => (globalThis.fetch = (async () => Response.json({ model: "jev", answers: ELIGIBLE })) as any);
const row = (DB: any, id: string) => DB.raw.query("SELECT status, generating_at FROM photos WHERE id = ?").get(id) as any;

test("queueState: now while in flight, soon for the cron, later once the day's cap is spent", () => {
  const t = 1_000_000_000;
  expect(queueState({ status: "classified", generating_at: t - 1000 }, 0, 20, t)).toBe("now");
  expect(queueState({ status: "classified", generating_at: t - GENERATING_MS - 1 }, 0, 20, t)).toBe("soon");
  expect(queueState({ status: "classified", generating_at: null }, 19, 20, t)).toBe("soon");
  expect(queueState({ status: "classified", generating_at: null }, 20, 20, t)).toBe("later");
  expect(queueState({ status: "generated", generating_at: null }, 0, 20, t)).toBeNull();
});

test("instant generation: at most INSTANT_PER_IP per IP per day; tests, rejects and a spent cap stay out of the queue", async () => {
  const { env, DB, sent, add } = setup();
  jev();
  for (let i = 0; i < INSTANT_PER_IP + 2; i++) add(`p${i}`);
  add("other", "h2");
  add("t", "h3", 1);
  for (let i = 0; i < INSTANT_PER_IP + 2; i++) await classifyAndQueue(env, `p${i}`);
  await classifyAndQueue(env, "other");
  await classifyAndQueue(env, "t");
  expect(sent).toEqual(["p0", "p1", "p2", "p3", "p4", "other"]);
  expect(row(DB, "p0").generating_at).toBeGreaterThan(0);
  expect(row(DB, "p5")).toEqual({ status: "classified", generating_at: null }); // 6th from the same IP: cron
  expect(row(DB, "t")).toEqual({ status: "classified", generating_at: null });

  // Cap spent: no queue, and the IP's slot isn't burned.
  DB.raw.run("INSERT INTO counters (k, n) VALUES (?, 20)", [`gen:${dayKey()}`]);
  add("late", "h9");
  await classifyAndQueue(env, "late");
  expect(sent.length).toBe(6);
  expect(DB.raw.query("SELECT n FROM counters WHERE k LIKE 'geninst:h9:%'").get()).toBeNull();

  // Rejected: never queued.
  globalThis.fetch = (async () => Response.json({ model: "jev", answers: { ...ELIGIBLE, is_rio: { noul: 0.1 } } })) as any;
  add("rej", "h4");
  await classifyAndQueue(env, "rej");
  expect(row(DB, "rej").status).toBe("rejected");
  expect(sent.length).toBe(6);
});

test("queue send failure clears the marker so the cron takes it", async () => {
  const { env, DB, add } = setup();
  jev();
  add("a");
  await classifyAndQueue({ ...env, GEN_QUEUE: { send: async () => { throw new Error("down"); } } }, "a");
  expect(row(DB, "a")).toEqual({ status: "classified", generating_at: null });
});

test("cron skips a photo that is generating right now", async () => {
  const { env, DB, add } = setup();
  const calls: string[] = [];
  globalThis.fetch = (async (u: string) => (calls.push(String(u)), new Response("down", { status: 500 }))) as any;
  add("busy", "h", 0, "classified", Date.now());
  add("stale", "h", 0, "classified", Date.now() - GENERATING_MS - 1);
  await tick(env);
  expect(calls.filter((u) => u.includes("chat/completions")).length).toBe(1); // only "stale"
  expect(row(DB, "busy").status).toBe("classified");
  expect(row(DB, "stale")).toEqual({ status: "failed", generating_at: null });
});

test("/api/photo exposes queue; /f and /img/s only for generated, non-test photos", async () => {
  const { env, DB, add, PHOTOS } = setup();
  add("now", "h", 0, "classified", Date.now());
  add("wait", "h", 0, "classified");
  add("t", "h", 1, "generated");
  add("g", "h", 0, "generated");
  DB.raw.run(`UPDATE photos SET caption = 'Rua <b>&</b> "fios"', credit = 'Foto: X', credit_url = 'https://commons.wikimedia.org/x' WHERE id = 'g'`);
  PHOTOS.store.set("g/g", new Uint8Array([9]));
  const get = (p: string) => worker.fetch(new Request(`https://riosemfio.com${p}`), env, ctx);
  expect(((await (await get("/api/photo/now")).json()) as any).queue).toBe("now");
  expect(((await (await get("/api/photo/wait")).json()) as any).queue).toBe("soon");
  expect(((await (await get("/api/photo/g")).json()) as any).queue).toBeNull();
  DB.raw.run("INSERT INTO counters (k, n) VALUES (?, 20)", [`gen:${dayKey()}`]);
  expect(((await (await get("/api/photo/wait")).json()) as any).queue).toBe("later");
  expect(JSON.stringify(await (await get("/api/photo/wait")).json())).not.toContain("generating_at");

  for (const id of ["t", "now", "nope"]) {
    expect((await get(`/f/${id}`)).status).toBe(404);
    expect((await get(`/img/s/${id}`)).status).toBe(404);
  }
  const f = await get("/f/g");
  expect(f.status).toBe(200);
  const html = await f.text();
  expect(html).toContain('<meta property="og:title" content="Imagina essa rua sem fio">');
  expect(html).toContain('<meta property="og:image" content="https://riosemfio.com/img/s/g">');
  expect(html).toContain("Rua &#60;b&#62;&#38;&#60;/b&#62; &#34;fios&#34;");
  expect(html).not.toContain("<b>&</b>");
  expect(html).toContain("Manda a foto da sua rua");
  DB.raw.run("UPDATE photos SET caption = 'Rua no centro.' WHERE id = 'g'");
  expect(await (await get("/f/g")).text()).toContain('content="Rua no centro. Arrasta');
  // Share card can't be composed by this IMAGES stub: falls back to the "after" image.
  const s = await get("/img/s/g");
  expect(s.status).toBe(200);
  expect(new Uint8Array(await s.arrayBuffer())).toEqual(new Uint8Array([9]));
});
