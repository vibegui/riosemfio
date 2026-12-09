// Admin as an MCP App (same scheme as builders-day): tools + one ui:// HTML resource, stateless Streamable HTTP.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { ADMIN_HTML } from "./admin-ui";
import { why } from "./core";
import { DONATION_STATUSES, type Env, STATUSES, analytics, approve, b64, budgets, generate, getPhoto, listDonations, listPhotos, reclassify, reject, remove, signedImg } from "./ops";

export const UI = "ui://riosemfio/admin";
const MCP_APP_MIME = "text/html;profile=mcp-app";
const ui = { ui: { resourceUri: UI } };
const INLINE_MAX = 3 * 1024 * 1024;

const ok = (data: Record<string, unknown>) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: data });
const id = { id: z.string().describe("Photo id (uuid)") };
type Row = Record<string, any>;

function server(env: Env, origin: string) {
  const s = new McpServer({ name: "riosemfio", version: "0.1.0" });
  const withWhy = (p: Row) => ({ ...p, why: why(p as any) });
  const after = async (photoId: string, extra: Record<string, unknown>) => {
    const p = await getPhoto(env, photoId);
    return ok({ ...extra, photo: p ? withWhy(p) : null });
  };

  s.registerTool(
    "list_submissions",
    {
      description:
        "Uploaded photos, newest first: status, is_test, the vision scores (is_rio, ok, score_wires/chaos/beauty 0-10), rank (beauty×2 + wires + chaos), caption, error, raw model output, gen_prompt_version, Jev's self-critique of the generation (critique JSON, critique_score 0-10, needs_review), why (eligibility explained), a 1h thumbnail link; plus today's budgets.",
      inputSchema: {
        status: z.enum(STATUSES).optional(),
        is_test: z.boolean().optional().describe("true = only test uploads, false = only real ones; omit for both"),
        needs_review: z.boolean().optional().describe("true = only generations Jev's self-critique flagged"),
        limit: z.number().int().min(1).max(200).default(30),
        offset: z.number().int().min(0).default(0),
      },
      _meta: ui,
    },
    async (f) => {
      const photos = await listPhotos(env, f);
      const thumbs = await Promise.all(photos.map((p: Row) => (p.status === "removed" ? null : signedImg(env, origin, p.status === "generated" ? "g" : "o", p.id))));
      return ok({ photos: photos.map((p: Row, i) => ({ ...withWhy(p), thumb: thumbs[i] })), ...f, ...(await budgets(env)) });
    },
  );

  s.registerTool(
    "get_submission",
    {
      description: "One photo with everything: scores, raw model output, why, and 1h admin links to the original and the generated image (inline_images = data URLs instead, up to 3 MB each).",
      inputSchema: { ...id, inline_images: z.boolean().default(false) },
      _meta: ui,
    },
    async ({ id, inline_images }) => {
      const p = (await getPhoto(env, id)) as Row | null;
      if (!p) return { ...ok({ error: "not found" }), isError: true };
      const img = async (kind: "o" | "g") => {
        if (p.status === "removed" || (kind === "g" && !p.generated_key)) return null;
        if (!inline_images) return signedImg(env, origin, kind, id);
        const obj = await env.PHOTOS.get(`${kind}/${id}`);
        if (!obj || obj.size > INLINE_MAX) return null;
        return `data:${obj.httpMetadata?.contentType ?? "image/jpeg"};base64,${b64(await obj.arrayBuffer())}`;
      };
      const { generated_key: _, ...photo } = p;
      return ok({ photo: withWhy(photo), images: { original: await img("o"), generated: await img("g") } });
    },
  );

  s.registerTool(
    "remove",
    { description: "Remove a photo for good: deletes the original and the generated image from R2, marks the row 'removed' (out of gallery and cron). Irreversible.", inputSchema: id },
    async ({ id }) => after(id, { removed: await remove(env, id) }),
  );
  s.registerTool(
    "reject",
    { description: "Reject a photo: out of the gallery and the generation queue. Images are kept (approve undoes it).", inputSchema: id },
    async ({ id }) => after(id, { changed: await reject(env, id) }),
  );
  s.registerTool(
    "approve",
    { description: "Approve a rejected/failed/queued photo: status 'classified', so the hourly cron (or generate_now) can make it.", inputSchema: id },
    async ({ id }) => after(id, { changed: await approve(env, id) }),
  );
  s.registerTool(
    "reclassify",
    { description: "Run the vision model on a photo again. Costs one unit of the daily upload (vision) budget; result 'cap' when spent.", inputSchema: id },
    async ({ id }) => after(id, { result: await reclassify(env, id) }),
  );
  s.registerTool(
    "generate_now",
    {
      description:
        "PAID: send a classified (or failed) photo to the image model now; force = redo an already generated one (replaces its image). Takes one unit of DAILY_GEN_CAP first, never given back; result generated | failed | cap | nokey | missing. Jev then critiques the result (needs_review).",
      inputSchema: { ...id, force: z.boolean().default(false) },
    },
    async ({ id, force }) => after(id, { result: await generate(env, id, force) }),
  );

  s.registerTool(
    "analytics",
    {
      description:
        "Last N days per Rio day: uploads (by upload day, each with its current status: classified/rejected/failed/removed/queued), generated (by generation day), gen_units (paid calls attempted); totals, today's caps, estimated image spend (USD, estimate), Pix donations (pix_created by creation day, pix_paid + pix_paid_cents by payment day; paid = confirmed by AbacatePay's webhook). switches = before/after flips in the gallery per day; switch_photos = top 100 photos by switches (all time): switches, unique devices, avg per device, likes, 1h thumbnail.",
      inputSchema: { days: z.number().int().min(1).max(90).default(30), include_test: z.boolean().default(false) },
      _meta: ui,
    },
    async ({ days, include_test }) => {
      const a = await analytics(env, days, include_test);
      const thumbs = await Promise.all(a.switch_photos.map((p) => signedImg(env, origin, "g", p.id)));
      return ok({ ...a, switch_photos: a.switch_photos.map((p, i) => ({ ...p, thumb: thumbs[i] })) });
    },
  );

  s.registerTool(
    "list_donations",
    {
      description:
        "Pix donations (AbacatePay), newest first: id, amount_cents, status (pending|paid|expired; paid = confirmed by the webhook), created_at, paid_at, is_test. Totals ignore the status filter: generated, paid, pending, conversion_pct, paid_brl (all time), paid_today_brl (Rio day). webhook.last_at/count = verified webhook events received (ignored ones too).",
      inputSchema: {
        status: z.enum(DONATION_STATUSES).optional(),
        include_test: z.boolean().default(false),
        limit: z.number().int().min(1).max(100).default(30),
        offset: z.number().int().min(0).default(0),
      },
      _meta: ui,
    },
    async (f) => ok({ ...(await listDonations(env, f)), ...f }),
  );

  s.registerResource("admin", UI, { mimeType: MCP_APP_MIME, description: "Rio sem Fio admin: queue (moderation + AI debug), analytics and Pix" }, async () => ({
    // Thumbnails are signed links to this origin: let the host's sandbox load them.
    contents: [{ uri: UI, mimeType: MCP_APP_MIME, text: ADMIN_HTML, _meta: { ui: { csp: { resourceDomains: [origin] } } } }],
  }));
  return s;
}

/** One server + transport per request: the SDK transport is single-use. */
export async function handleMcp(req: Request, env: Env): Promise<Response> {
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server(env, new URL(req.url).origin).connect(transport);
  return transport.handleRequest(req);
}
