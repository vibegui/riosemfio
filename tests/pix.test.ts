import { afterEach, expect, test } from "bun:test";
import worker from "../src/index";
import { abacatepaySignature, analytics, listDonations, tick } from "../src/ops";
import { fakeD1 } from "./helpers";

const SECRET = "s".repeat(64);
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;
const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));

const env = () => ({ DB: fakeD1(), ABACATEPAY_API_KEY: "k", ABACATEPAY_WEBHOOK_SECRET: SECRET, PIX_LIMIT: { limit: async () => ({ success: true }) } }) as any;
const paid = (id: string) => JSON.stringify({ id: "log_1", event: "transparent.completed", data: { transparent: { id, status: "PAID", amount: 500 } } });

async function hook(e: any, raw: string, { secret = SECRET, sig }: { secret?: string; sig?: string } = {}) {
  const res = await worker.fetch(
    new Request(`https://riosemfio.com/api/pix/webhook?webhookSecret=${secret}`, {
      method: "POST",
      headers: { "x-webhook-signature": sig ?? (await abacatepaySignature(raw)) },
      body: raw,
    }),
    e,
    ctx,
  );
  return { status: res.status, body: res.status === 200 ? ((await res.json()) as any) : null };
}

async function createPix(e: any, reais: number, test = false) {
  globalThis.fetch = (async () =>
    Response.json({ data: { id: `pix_char_${reais}`, brCode: "000201", brCodeBase64: "iVBO", expiresAt: "x" } })) as any;
  return worker.fetch(
    new Request("https://riosemfio.com/api/pix", {
      method: "POST",
      headers: { origin: "https://riosemfio.com", "content-type": "application/json", ...(test ? { "x-riosemfio-test": "1" } : {}) },
      body: JSON.stringify({ reais }),
    }),
    e,
    ctx,
  );
}

test("/api/pix records a pending donation (test header → is_test)", async () => {
  const e = env();
  expect((await createPix(e, 5)).status).toBe(200);
  expect((await createPix(e, 7, true)).status).toBe(200);
  expect(e.DB.raw.query("SELECT id, amount_cents, status, is_test FROM donations ORDER BY id").all()).toEqual([
    { id: "pix_char_5", amount_cents: 500, status: "pending", is_test: 0 },
    { id: "pix_char_7", amount_cents: 700, status: "pending", is_test: 1 },
  ]);
});

test("webhook fails closed: no secret configured, wrong secret, bad signature, tampered body", async () => {
  const e = env();
  await createPix(e, 5);
  const raw = paid("pix_char_5");
  expect((await hook({ ...e, ABACATEPAY_WEBHOOK_SECRET: undefined }, raw)).status).toBe(401);
  expect((await hook(e, raw, { secret: "nope" })).status).toBe(401);
  expect((await hook(e, raw, { sig: "AAAA" })).status).toBe(401);
  expect((await hook(e, raw.replace("500", "999"), { sig: await abacatepaySignature(raw) })).status).toBe(401);
  expect(e.DB.raw.query("SELECT status FROM donations").get()).toEqual({ status: "pending" });
});

test("webhook: paid once, duplicate is a no-op, unknown charge and other events ignored", async () => {
  const e = env();
  await createPix(e, 5);
  expect((await hook(e, paid("pix_char_5"))).body).toEqual({ result: "paid" });
  const first = e.DB.raw.query("SELECT paid_at FROM donations").get().paid_at;
  expect((await hook(e, paid("pix_char_5"))).body).toEqual({ result: "duplicate" });
  expect(e.DB.raw.query("SELECT status, paid_at FROM donations").get()).toEqual({ status: "paid", paid_at: first });
  expect((await hook(e, paid("pix_char_other_project"))).body).toEqual({ result: "ignored" });
  expect((await hook(e, JSON.stringify({ event: "transparent.refunded", data: { transparent: { id: "pix_char_5" } } }))).body).toEqual({ result: "ignored" });
  expect(e.DB.raw.query("SELECT COUNT(*) AS n FROM donations").get()).toEqual({ n: 1 });
});

test("analytics: Pix created/paid/R$ per day, tests excluded; cron expires old pending (late payment still counts)", async () => {
  const e = env();
  await createPix(e, 5);
  await createPix(e, 10);
  await createPix(e, 7, true);
  await hook(e, paid("pix_char_10"));
  await hook(e, paid("pix_char_7"));
  e.DB.raw.run("UPDATE donations SET created_at = created_at - 3600000 WHERE id = 'pix_char_5'");
  await tick(e);
  expect(e.DB.raw.query("SELECT status FROM donations WHERE id = 'pix_char_5'").get()).toEqual({ status: "expired" });

  const a = await analytics({ ...e, DAILY_GEN_CAP: "20", DAILY_UPLOAD_CAP: "500" });
  expect(a.pix).toEqual({ created: 2, paid: 1, paid_brl: 10 });
  expect(a.totals).toMatchObject({ pix_created: 2, pix_paid: 1, pix_paid_cents: 1000 });
  expect(a.series.at(-1)).toMatchObject({ pix_paid: 1, pix_paid_cents: 1000 });
  expect((await analytics({ ...e, DAILY_GEN_CAP: "20", DAILY_UPLOAD_CAP: "500" }, 30, true)).pix).toEqual({ created: 3, paid: 2, paid_brl: 17 });

  await hook(e, paid("pix_char_5")); // paid after it expired
  expect(e.DB.raw.query("SELECT status FROM donations WHERE id = 'pix_char_5'").get()).toEqual({ status: "paid" });
});

test("list_donations: rows + totals (tests excluded unless asked), status filter, last webhook (ignored events count)", async () => {
  const e = env();
  const none = await listDonations(e);
  expect(none.webhook).toEqual({ last_at: null, count: 0 });
  expect(none.totals).toEqual({ generated: 0, paid: 0, pending: 0, conversion_pct: 0, paid_brl: 0, paid_today_brl: 0 });

  await createPix(e, 5);
  await createPix(e, 10);
  await createPix(e, 20);
  await createPix(e, 7, true);
  await hook(e, paid("pix_char_10"));
  await hook(e, paid("pix_char_7"));
  await hook(e, paid("pix_char_other_project")); // ignored but verified
  await hook(e, paid("pix_char_5"), { secret: "nope" }); // unverified: not recorded
  e.DB.raw.run("UPDATE donations SET paid_at = paid_at - 2 * 86400000 WHERE id = 'pix_char_10'"); // paid 2 days ago
  e.DB.raw.run("UPDATE donations SET status = 'paid', paid_at = ? WHERE id = 'pix_char_20'", [Date.now()]);

  const r = await listDonations(e);
  expect(r.totals).toEqual({ generated: 3, paid: 2, pending: 1, conversion_pct: 66.7, paid_brl: 30, paid_today_brl: 20 });
  expect(r.donations.map((d: any) => d.id).sort()).toEqual(["pix_char_10", "pix_char_20", "pix_char_5"]);
  expect(r.webhook.count).toBe(3);
  expect(Date.now() - r.webhook.last_at!).toBeLessThan(5000);

  const t = await listDonations(e, { include_test: true, status: "paid", limit: 1 });
  expect(t.totals).toMatchObject({ generated: 4, paid: 3, paid_brl: 37, paid_today_brl: 27 });
  expect(t.donations).toHaveLength(1);
  expect(t.donations[0].status).toBe("paid");
  expect((await listDonations(e, { status: "pending" })).donations.map((d: any) => d.id)).toEqual(["pix_char_5"]);
});
