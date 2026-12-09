import { expect, test } from "bun:test";
import { spendLevel } from "../src/core";
import { checkSpend } from "../src/ops";
import { fakeD1 } from "./helpers";

test("spendLevel: highest crossed threshold", () => {
  expect(spendLevel(0.9, 100)).toBe(0);
  expect(spendLevel(80, 100)).toBe(80);
  expect(spendLevel(96, 100)).toBe(95);
  expect(spendLevel(120, 100)).toBe(95);
  expect(spendLevel(50, null)).toBe(0); // no limit = nothing to alert on
  expect(spendLevel(2, 100, [1])).toBe(1);
});

test("checkSpend stores usage and alerts once per threshold, again after the limit is raised", async () => {
  const DB = fakeD1();
  const sent: any[] = [];
  let usage = 0.9, limit = 100;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ data: { usage, limit } })) as any;
  const env = { DB, OPENROUTER_API_KEY: "k", ALERT_EMAIL: "a@b.c", EMAIL: { send: async (m: any) => void sent.push(m) } } as any;
  try {
    expect(await checkSpend(env, [1, 95])).toMatchObject({ usage_usd: 0.9, limit_usd: 100, level: 0 });
    usage = 2;
    expect((await checkSpend(env, [1, 95]))!.level).toBe(1);
    await checkSpend(env, [1, 95]); // same level: no second mail
    expect(sent.length).toBe(1);
    expect(sent[0].subject).toContain("1%");
    usage = 96;
    await checkSpend(env, [1, 95]);
    expect(sent.length).toBe(2);
    limit = 10000; // Gui raises the limit: level drops, re-arms
    expect((await checkSpend(env, [1, 95]))!.level).toBe(0);
    usage = 200;
    await checkSpend(env, [1, 95]);
    expect(sent.length).toBe(3);
    globalThis.fetch = (async () => new Response("down", { status: 502 })) as any;
    expect(await checkSpend(env, [1, 95])).toBeNull(); // failure keeps the last good snapshot
    expect((await DB.prepare("SELECT n FROM counters WHERE k = 'or:usage_c'").first()).n).toBe(20000);
  } finally {
    globalThis.fetch = realFetch;
  }
});
