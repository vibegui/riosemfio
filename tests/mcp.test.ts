import { afterEach, beforeAll, expect, mock, test } from "bun:test";
import { resetJwks } from "../src/auth";
import worker from "../src/index";
import { fakeD1, fakeR2 } from "./helpers";

const URL_ = "https://riosemfio.com/mcp";
const TOKEN = "t0k";
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetJwks();
});

function setup(extra: Record<string, unknown> = {}) {
  const DB = fakeD1();
  const PHOTOS = fakeR2();
  const row = (id: string, status: string, s: [number, number, number, number, number] | null, more = "") => {
    DB.raw.run(
      `INSERT INTO photos (id, r2_key, mime, created_at, ip_hash, status, is_rio, ok, score_wires, score_chaos, score_beauty, caption, raw ${more ? ", generated_key, generated_at" : ""})
       VALUES (?, ?, 'image/jpeg', ?, 'h', ?, ?, ?, ?, ?, ?, 'Lapa', '{"wires": 1}' ${more ? ", ?, ?" : ""})`,
      [id, `o/${id}`, Date.now(), status, ...(s ?? [null, null, null, null, null]), ...(more ? [more, Date.now()] : [])],
    );
    PHOTOS.store.set(`o/${id}`, new Uint8Array([0xff, 0xd8, 0xff, 1]));
    if (more) PHOTOS.store.set(more, new Uint8Array([0xff, 0xd8, 0xff, 2]));
  };
  row("a", "classified", [1, 1, 8, 5, 7]);
  row("b", "rejected", [1, 1, 2, 5, 9]);
  row("c", "generated", [1, 1, 9, 9, 9], "g/c");
  const env = { DB, PHOTOS, ADMIN_TOKEN: TOKEN, ADMIN_EMAILS: "gui@deco.cx", DAILY_GEN_CAP: "20", DAILY_UPLOAD_CAP: "500", ...extra } as any;
  return { env, DB, PHOTOS };
}

const post = (env: any, headers: Record<string, string>, body: object, url = URL_) =>
  worker.fetch(
    new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
    }),
    env,
    ctx,
  );
const rpc = async (env: any, method: string, params: unknown = {}) => ((await (await post(env, { authorization: `Bearer ${TOKEN}` }, { method, params })).json()) as any).result;
const tool = async (env: any, name: string, args: object = {}) => (await rpc(env, "tools/call", { name, arguments: args })).structuredContent;

test("auth: 401 without credentials or with a wrong token; ADMIN_TOKEN via Bearer / x-mcp-auth / ?token=", async () => {
  const { env } = setup();
  const status = async (h: Record<string, string>, url?: string) => (await post(env, h, { method: "tools/list" }, url)).status;
  expect(await status({})).toBe(401);
  expect(await status({ authorization: "Bearer nope" })).toBe(401);
  expect(await status({ authorization: `Bearer ${TOKEN}` })).toBe(200);
  expect(await status({ "x-mcp-auth": TOKEN })).toBe(200);
  expect(await status({}, `${URL_}?token=${TOKEN}`)).toBe(200);
  expect(await status({ authorization: "Bearer " }, URL_)).toBe(401);
  expect((await post({ ...env, ADMIN_TOKEN: undefined }, { authorization: "Bearer " }, { method: "tools/list" })).status).toBe(401); // fails closed
});

test("auth: deco.chat identity JWT for an ADMIN_EMAILS address only", async () => {
  const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", keys.publicKey)), kid: "k1" };
  globalThis.fetch = mock(async () => Response.json({ keys: [jwk] })) as any;
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const jwt = async (email: string) => {
    const body = `${enc({ alg: "EdDSA", kid: "k1" })}.${enc({ iss: "https://chat.decocms.com", aud: URL_, exp: Math.floor(Date.now() / 1000) + 300, email })}`;
    const sig = await crypto.subtle.sign({ name: "Ed25519" }, keys.privateKey, new TextEncoder().encode(body));
    return `${body}.${Buffer.from(sig).toString("base64url")}`;
  };
  const { env } = setup();
  expect((await post(env, { "x-deco-chat-identity": await jwt("Gui@deco.cx") }, { method: "tools/list" })).status).toBe(200);
  expect((await post(env, { "x-deco-chat-identity": await jwt("eve@deco.cx") }, { method: "tools/list" })).status).toBe(403);
  // Regression: deco.chat renamed the header (vibebook purge); the old name is no longer read.
  expect((await post(env, { "x-vibebook-identity": await jwt("Gui@deco.cx") }, { method: "tools/list" })).status).toBe(401);
});

test("CORS: deco.chat preflight gets 204 + headers, its 401 is readable; other origins get nothing", async () => {
  const { env } = setup();
  const pre = await worker.fetch(new Request(URL_, { method: "OPTIONS", headers: { origin: "https://chat.decocms.com", "access-control-request-method": "POST" } }), env, ctx);
  expect(pre.status).toBe(204);
  expect(pre.headers.get("access-control-allow-origin")).toBe("https://chat.decocms.com");
  expect(pre.headers.get("access-control-allow-headers")).toContain("x-deco-chat-identity");
  const denied = await post(env, { origin: "https://chat.decocms.com" }, { method: "tools/list" });
  expect(denied.status).toBe(401);
  expect(denied.headers.get("access-control-allow-origin")).toBe("https://chat.decocms.com");
  const other = await worker.fetch(new Request(URL_, { method: "OPTIONS", headers: { origin: "https://evil.test" } }), env, ctx);
  expect(other.headers.get("access-control-allow-origin")).toBeNull();
});

test("tools/list has the admin tools and the MCP App resource", async () => {
  const { env } = setup();
  const { tools } = await rpc(env, "tools/list");
  expect(tools.map((t: any) => t.name).sort()).toEqual(["analytics", "approve", "generate_now", "get_submission", "list_donations", "list_submissions", "reclassify", "reject", "remove"]);
  expect(tools.filter((t: any) => t._meta?.ui?.resourceUri === "ui://riosemfio/admin").map((t: any) => t.name)).toEqual(["list_submissions", "get_submission", "analytics", "list_donations"]);
  const { contents } = await rpc(env, "resources/read", { uri: "ui://riosemfio/admin" });
  expect(contents[0].mimeType).toBe("text/html;profile=mcp-app");
  expect(contents[0].text).toContain('"list_submissions"');
  expect(contents[0]._meta.ui.csp.resourceDomains).toEqual(["https://riosemfio.com"]);
});

test("list_submissions explains each photo and signs thumbnails; signed links open /img, tampered ones don't", async () => {
  const { env } = setup();
  const { photos, today, caps } = await tool(env, "list_submissions", { is_test: false });
  expect(photos.map((p: any) => p.id).sort()).toEqual(["a", "b", "c"]);
  const a = photos.find((p: any) => p.id === "a");
  expect(a).toMatchObject({ rank: 7 * 2 + 8 + 5, raw: '{"wires": 1}', why: "elegível · rank 27 (beleza×2 + fios + caos)" });
  expect(photos.find((p: any) => p.id === "b").why).toBe("poucos fios (2/10, precisa ≥ 4)");
  expect(today).toEqual({ gen: 0, upload: 0, critique: 0 });
  expect(caps.gen).toBe(20);
  expect((await tool(env, "list_submissions", { status: "generated" })).photos.map((p: any) => p.id)).toEqual(["c"]);

  const img = (u: string) => worker.fetch(new Request(u), env, ctx);
  expect((await img(a.thumb)).status).toBe(200);
  expect((await img(a.thumb.replace(/sig=./, "sig=X"))).status).toBe(404);
  expect((await img("https://riosemfio.com/img/o/a")).status).toBe(404); // original stays private
  const { images } = await tool(env, "get_submission", { id: "c" });
  expect(images.generated).toContain("/img/g/c?exp=");
  expect((await tool(env, "get_submission", { id: "c", inline_images: true })).images.original).toStartWith("data:image/jpeg;base64,");
});

test("moderation: reject / approve / remove; generate_now goes through the cap and never calls out without a key", async () => {
  const { env, PHOTOS } = setup();
  globalThis.fetch = mock(async () => new Response("no network in tests", { status: 500 })) as any;
  expect((await tool(env, "reject", { id: "a" })).photo.status).toBe("rejected");
  expect((await tool(env, "approve", { id: "a" })).photo.status).toBe("classified");
  expect((await tool(env, "generate_now", { id: "a" })).result).toBe("nokey");
  expect((await tool({ ...env, OPENROUTER_API_KEY: "k", DAILY_GEN_CAP: "0" }, "generate_now", { id: "a" })).result).toBe("cap");
  expect(globalThis.fetch).not.toHaveBeenCalled();

  const r = await tool(env, "remove", { id: "c" });
  expect(r.photo.status).toBe("removed");
  expect(PHOTOS.store.has("o/c") || PHOTOS.store.has("g/c")).toBe(false);
  expect((await tool(env, "approve", { id: "c" })).changed).toBe(false); // original is gone
  expect((await tool({ ...env, DAILY_UPLOAD_CAP: "0" }, "reclassify", { id: "a" })).result).toBe("cap");
});

test("analytics: 30 days of zeros plus today's counts, estimate flagged", async () => {
  const { env, DB } = setup();
  DB.raw.run("INSERT INTO counters (k, n) VALUES (?, 2)", [`gen:${new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)}`]);
  const a = await tool(env, "analytics", {});
  expect(a.series.length).toBeGreaterThanOrEqual(30);
  expect(a.totals).toMatchObject({ uploads: 3, classified: 1, rejected: 1, generated: 1, gen_units: 2 });
  expect(a.spend).toMatchObject({ estimate: true, gen_units: 2 });
  expect(a.today.gen).toBe(2);
  expect(a.pix).toEqual({ created: 0, paid: 0, paid_brl: 0 });
});

test("credit: admin sets it (https only), gallery returns it", async () => {
  const { env } = setup();
  const req = (body: object, auth = TOKEN) =>
    worker.fetch(new Request("https://riosemfio.com/admin/credit/c", { method: "POST", headers: { authorization: `Bearer ${auth}` }, body: JSON.stringify(body) }), env, ctx);
  expect((await req({ credit: "Foto: X" }, "nope")).status).toBe(401);
  expect((await req({ credit: "Foto: X", credit_url: "javascript:alert(1)" })).status).toBe(400);
  const url = "https://commons.wikimedia.org/wiki/File:A.jpg";
  expect(await (await req({ credit: "Foto: X · CC BY 4.0", credit_url: url })).json()).toEqual({ ok: true });
  const g = (await (await worker.fetch(new Request("https://riosemfio.com/api/gallery"), env, ctx)).json()) as any;
  expect(g.photos[0]).toMatchObject({ id: "c", credit: "Foto: X · CC BY 4.0", credit_url: url });
});

test("generate force=1 redoes a generated photo through the cap; Jev critique flags it, its failure never fails the generation", async () => {
  const img = "data:image/png;base64," + "A".repeat(40);
  const IMAGES = { input: () => ({ transform: () => ({ output: async () => ({ response: () => new Response("jpg") }) }) }) };
  const answers = { wires_remaining: { noul: 0.1 }, bare_poles_remaining: { noul: 0.9 }, same_place: { noul: 0.9 }, over_renovated: { noul: 0.1 }, quality: { score: 3 } };
  let jevOk = true;
  const calls: string[] = [];
  globalThis.fetch = mock(async (u: string) => {
    calls.push(String(u));
    if (String(u).includes("decisions")) return jevOk ? Response.json({ model: "jev", answers }) : new Response("down", { status: 502 });
    return Response.json({ choices: [{ message: { images: [{ image_url: { url: img } }] } }] });
  }) as any;
  const { env, DB } = setup({ OPENROUTER_API_KEY: "k", IMAGES, DAILY_CRITIQUE_CAP: "1" });
  expect((await tool(env, "generate_now", { id: "c" })).result).toBe("missing"); // already generated, no force
  const r = await tool(env, "generate_now", { id: "c", force: true });
  expect(r.result).toBe("generated");
  expect(r.photo).toMatchObject({ gen_prompt_version: 2, needs_review: 1, critique_score: 8 });
  expect(JSON.parse(r.photo.critique).flags).toEqual(["bare_poles_remaining"]);
  expect((await tool(env, "list_submissions", { needs_review: true })).photos.map((p: any) => p.id)).toEqual(["c"]);

  // Critique cap spent: the next generation still succeeds, with no critique and no Jev call.
  jevOk = false;
  const n = calls.length;
  const r2 = await tool(env, "generate_now", { id: "c", force: true });
  expect(r2.result).toBe("generated");
  expect(r2.photo).toMatchObject({ critique: null, needs_review: 0 });
  expect(calls.length).toBe(n + 1); // image call only
  DB.raw.run("DELETE FROM counters WHERE k LIKE 'critique:%'");
  expect((await tool(env, "generate_now", { id: "c", force: true })).result).toBe("generated"); // Jev 502 → still generated
  expect((DB.raw.query("SELECT n FROM counters WHERE k LIKE 'gen:%'").get() as any).n).toBe(3);
});
