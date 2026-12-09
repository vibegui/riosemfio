# riosemfio

deco.chat room: e77e7d7478bb (`.deco-chat`).

Rio sem Fio: people upload photos of Rio; Jev (`JUDGE_MODEL`, TypeSafe decision model on OpenRouter's `/api/alpha/decisions`)
judges them (Rio? safe? wires, chaos, beauty; image resized to ≤1568 px by the Images binding), Workers AI writes the caption;
an hourly cron sends the best-ranked ones to Nano Banana 3 via OpenRouter (`IMAGE_MODEL`), which returns the same photo
without exposed wires. Gallery shows before/after. Pix donations via AbacatePay: `/api/pix` records each charge in D1 `donations`
(pending); `POST /api/pix/webhook` (AbacatePay webhook v2, `transparent.completed`; secret via `X-Webhook-Secret` or
`?webhookSecret=` + HMAC `X-Webhook-Signature`, fails closed) marks it paid once; the cron marks unpaid ones expired.
Unknown charge ids (other projects on the same AbacatePay account) are ignored.

One Worker (Hono, `src/index.ts`), pure logic in `src/core.ts` (tested in `tests/`), static page in
`public/` (vanilla JS, no build). D1 `riosemfio`, R2 `riosemfio-photos`, personal Cloudflare
account (`account_id` in `wrangler.jsonc`).

## Generation prompt
Before changing `GENERATE_PROMPT` read `docs/generation-lessons.md`; append new lessons when a result is flagged
(Jev's self-critique sets `needs_review`) and bump `PROMPT_VERSION`. Redo one: `POST /admin/generate/:id?force=1`
(still one `gen` unit). Critique calls are capped by `DAILY_CRITIQUE_CAP` (default `DAILY_GEN_CAP`).

Copy: pt-BR carioca, 'você' (never 'tu'), positive/aspirational, no 'Zurique'.

## Rules that keep it from going viral-broke
- `DAILY_GEN_CAP` (100, raised by Gui on 2026-12-09; ~US$4/day max) is taken atomically in D1 **before** each paid OpenRouter image call and never
  given back. Failures count. Never add a path that calls the image model without `take(env, "gen", cap)`.
- `DAILY_UPLOAD_CAP` bounds judge (Jev) calls; uploads are also rate-limited per IP and Origin-checked.
- Failed classify/generate is marked `failed` and never retried automatically (no retry storms).
- Images are served only when `status = 'generated'` and not test. Originals stay private otherwise.
- OpenRouter key (hash bfc18e3f…, limit US$20/day, `limit_reset: daily`, set by Gui 2026-12-09): the cron reads `GET /api/v1/key` once per tick (`checkSpend`, no retries),
  stores usage (today's, `usage_daily`, when the limit resets daily)/limit in `counters` (`or:*`), shows it in admin analytics, and mails `ALERT_EMAIL` once at 80% and 95%
  (`send_email` binding, from alertas@riosemfio.com; raising the limit re-arms the alerts).
- Test uploads: header `x-riosemfio-test: 1` sets `is_test = 1`, excluded from gallery and cron.

## Shipping (standing approval from Gui)
Don't ask before shipping in this project. Every change goes out as a PR that is merged right away
(`gh pr create` then `gh pr merge --squash`; GitHub auto-merge isn't available on this private
repo), then deployed from `main` by Workers Builds (build command `bun run migrate` applies D1 migrations, then `npx wrangler deploy`). Build logs: `CF_ANALYTICS_TOKEN` in ~/Projects/vibebook/.dev.vars can read them (read-only). Still: `bun run check`
and `bun test` green first, never force-push `main`, and never weaken the cost caps above.

## Run
```bash
bun install && bun run check && bun test
cp .dev.vars.example .dev.vars && bun run dev      # :8787
bun run deploy                                      # migrations + deploy
```
Secrets (`wrangler secret put`): `ADMIN_TOKEN`, `OPENROUTER_API_KEY`, `ABACATEPAY_API_KEY`, `ABACATEPAY_WEBHOOK_SECRET`
(same value as builders-day; registered in AbacatePay → Integração → Webhooks with https://riosemfio.com/api/pix/webhook).
Project-specific OpenRouter key: `scripts/openrouter-key.sh riosemfio <limit_usd>` (needs a
provisioning key in Keychain `openrouter-provisioning` or `~/.config/openrouter/provisioning`).
Admin: `curl -H "authorization: Bearer $ADMIN_TOKEN" https://<host>/admin/photos` (also
`POST /admin/generate/:id`, `/admin/classify/:id`, `/admin/reject/:id`, `/admin/tick`).

Admin MCP App: `https://riosemfio.com/mcp` (Streamable HTTP, same scheme as builders-day: `src/mcp.ts`, UI in
`src/admin-ui.ts` as `ui://riosemfio/admin`). Auth: deco.chat identity JWT for an `ADMIN_EMAILS` address, or
`ADMIN_TOKEN` (Bearer / `x-mcp-auth` / `?token=`). Tools reuse `src/ops.ts`; `generate_now` goes through `take("gen")`,
`reclassify` through `take("upload")`. Thumbnails are 1h HMAC-signed `/img` links (key = `ADMIN_TOKEN`).
