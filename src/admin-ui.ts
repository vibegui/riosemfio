// The ui://riosemfio/admin page (MCP App). One HTML string, no build, no external JS.
// Hand-rolled MCP Apps bridge (postMessage JSON-RPC to the host), as in builders-day.
export const ADMIN_HTML = /* html */ `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rio sem Fio · admin</title>
<style>
:root{--bg:#0a3b2c;--panel:#0f4a37;--line:#1d5c47;--ink:#fff7e8;--dim:#a9c7b8;--lime:#c6ff3d;--pink:#ff3d8b;--sun:#ffd23f;--sky:#2ec4ff;
  color-scheme:dark;font:14px/1.45 "DM Sans",ui-sans-serif,system-ui,-apple-system,sans-serif}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--ink)}
button,select{font:inherit;color:inherit}
header{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--line);flex-wrap:wrap}
h1{font-size:16px;margin:0;font-weight:900;letter-spacing:-.02em}
h1 span{color:var(--lime)}
nav{display:flex;gap:4px;background:var(--panel);padding:3px;border-radius:999px;margin-left:auto}
nav button{border:0;background:none;padding:6px 14px;border-radius:999px;cursor:pointer;color:var(--dim);font-weight:700}
nav button[aria-selected=true]{background:var(--lime);color:#111}
.icon{border:1px solid var(--line);background:var(--panel);border-radius:999px;padding:6px 12px;cursor:pointer}
main{padding:14px}
[hidden]{display:none!important}
.err{color:var(--pink);margin:0 0 10px;font-weight:700}
.empty{padding:24px;text-align:center;color:var(--dim)}
.bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px;color:var(--dim)}
select{background:var(--panel);border:1px solid var(--line);border-radius:999px;padding:6px 10px}
.budget{margin-left:auto;font-variant-numeric:tabular-nums}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:16px;overflow:hidden;display:flex;flex-direction:column}
.thumb{position:relative;aspect-ratio:4/3;background:#06261c;display:grid;place-items:center;color:var(--dim);cursor:pointer;overflow:hidden}
.thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.body{padding:10px 12px;display:flex;flex-direction:column;gap:6px;flex:1}
.row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.chip{font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;padding:2px 8px;border-radius:999px;background:var(--line);color:var(--ink)}
.chip.generated{background:var(--lime);color:#111}.chip.classified{background:var(--sky);color:#111}.chip.rejected{background:var(--pink)}
.chip.failed{background:var(--sun);color:#111}.chip.removed{background:#333;color:var(--dim)}.chip.test{background:none;border:1px solid var(--dim);color:var(--dim)}
.flag{font-size:12px;color:var(--dim)}.flag.no{color:var(--pink)}
.when{margin-left:auto;font-size:12px;color:var(--dim)}
.score{display:grid;grid-template-columns:52px 1fr 22px;gap:6px;align-items:center;font-size:12px;color:var(--dim)}
.score i{display:block;height:6px;border-radius:3px;background:var(--line);overflow:hidden}
.score i b{display:block;height:100%}
.score span:last-child{text-align:right;color:var(--ink);font-variant-numeric:tabular-nums}
.caption{font-style:italic}
.orwarn{color:#ff3d8b;font-weight:600}
.why{font-size:13px;color:var(--lime)}.why.no{color:var(--sun)}
.error{font-size:12px;color:var(--pink);overflow-wrap:anywhere}
details{font-size:12px;color:var(--dim)}
details pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#06261c;padding:8px;border-radius:8px;margin:6px 0 0;color:var(--ink);max-height:220px;overflow:auto}
.actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:6px}
.actions button{border:0;border-radius:999px;padding:6px 11px;font-weight:800;font-size:12px;cursor:pointer;background:var(--line)}
.actions .gen{background:var(--lime);color:#111}.actions .del{background:var(--pink)}
.actions button.armed{outline:2px solid var(--sun)}
.actions button:disabled{opacity:.5}
.more{display:block;margin:14px auto}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:14px}
.kpi{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:10px 12px}
.kpi b{display:block;font-size:22px;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.kpi span{font-size:12px;color:var(--dim)}
h2{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--dim);margin:16px 0 6px}
svg{display:block;width:100%;height:160px;background:var(--panel);border:1px solid var(--line);border-radius:14px}
.legend{display:flex;gap:12px;flex-wrap:wrap;font-size:12px;color:var(--dim);margin-top:6px}
.legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:4px;vertical-align:-1px}
.note{font-size:12px;color:var(--dim);margin-top:10px}
dialog{background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:16px;padding:12px;max-width:min(960px,96vw)}
dialog::backdrop{background:#000a}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:8px}.pair img{width:100%;border-radius:10px;display:block}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line)}th{font-size:12px;color:var(--dim);font-weight:700}
.sw td img{width:56px;height:42px;object-fit:cover;border-radius:6px;display:block}
.sw th[data-k]{cursor:pointer}.sw th[aria-sort]{color:var(--lime)}.sw .cap{max-width:260px;font-size:12px;color:var(--dim)}
.chip.paid{background:var(--lime);color:#111}.chip.pending{background:var(--sun);color:#111}.chip.expired{background:#333;color:var(--dim)}
@media (max-width:560px){.pair{grid-template-columns:1fr}.budget{margin-left:0;width:100%}}
</style></head><body>
<header><h1>rio <span>sem fio</span> · admin</h1>
<nav><button data-tab="fila" aria-selected="true">Fila</button><button data-tab="analytics">Analytics</button><button data-tab="pix">Pix</button></nav>
<button class="icon" id="refresh" title="Atualizar">↻</button></header>
<main><div class="err" id="err"></div>
<section id="fila">
  <div class="bar">
    <select id="status"><option value="">todos</option><option>classified</option><option>generated</option><option>rejected</option><option>failed</option><option>queued</option><option>removed</option></select>
    <select id="test"><option value="false">reais</option><option value="">reais + teste</option><option value="true">só teste</option></select>
    <span class="budget" id="budget"></span>
  </div>
  <div class="grid" id="cards"></div>
  <button class="icon more" id="more" hidden>Carregar mais</button>
</section>
<section id="analytics" hidden></section>
<section id="pix" hidden>
  <div class="kpis" id="pixKpis"></div>
  <div class="bar">
    <select id="pixStatus"><option value="">todos</option><option value="paid">pagos</option><option value="pending">pendentes</option><option value="expired">expirados</option></select>
    <select id="pixTest"><option value="false">reais</option><option value="true">reais + teste</option></select>
    <span class="budget" id="hook"></span>
  </div>
  <table><thead><tr><th>valor</th><th>status</th><th>criado</th><th>pago</th></tr></thead><tbody id="pixRows"></tbody></table>
  <button class="icon more" id="pixMore" hidden>Carregar mais</button>
</section>
</main>
<dialog id="dlg"><div id="dlgBody"></div><div class="row" style="justify-content:flex-end;margin-top:8px"><button class="icon" id="dlgClose">Fechar</button></div></dialog>
<script>
let seq = 0, tab = "fila", offset = 0;
const PAGE = 30, pending = new Map(), $ = (id) => document.getElementById(id);
const post = (m) => parent.postMessage({ jsonrpc: "2.0", ...m }, "*");
const rpc = (method, params) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); post({ id, method, params }); });
addEventListener("message", (e) => {
  const m = e.data;
  if (e.source !== parent || !m || m.jsonrpc !== "2.0") return;
  if (m.id != null && !m.method && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id);
    return m.error ? p.rej(new Error(m.error.message)) : p.res(m.result);
  }
  if (m.id != null && m.method) post({ id: m.id, result: {} }); // ping, teardown
});
async function tool(name, args = {}) {
  const r = await rpc("tools/call", { name, arguments: args });
  if (r.isError) throw new Error(r.structuredContent?.error ?? r.content?.[0]?.text ?? "tool error");
  return r.structuredContent;
}
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const h = (tag, cls, ...kids) => { const n = el(tag, cls); n.append(...kids.filter((k) => k != null)); return n; };
const when = (t) => { if (!t) return ""; const d = new Date(t), s = (Date.now() - d) / 1000;
  return s < 60 ? "agora" : s < 3600 ? Math.floor(s / 60) + " min" : s < 86400 ? Math.floor(s / 3600) + " h" : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }); };
const fail = (err) => ($("err").textContent = err.message || String(err));
const pretty = (raw) => { try { return JSON.stringify(JSON.parse(raw.match(/\\{[\\s\\S]*\\}/)?.[0] ?? raw), null, 2); } catch { return raw; } };

function score(label, v, color) {
  const b = el("b"); b.style.width = ((v ?? 0) * 10) + "%"; b.style.background = color;
  return h("div", "score", el("span", "", label), h("i", "", b), el("span", "", v ?? "–"));
}
/** Image that falls back to an inline data URL (via get_submission) if the host blocks our origin. */
function img(src, id, kind) {
  const i = el("img"); i.loading = "lazy"; i.alt = "";
  i.onerror = async () => { i.onerror = null; try { const r = await tool("get_submission", { id, inline_images: true }); const u = r.images[kind === "g" ? "generated" : "original"]; if (u) i.src = u; else i.replaceWith(el("span", "", "sem imagem")); } catch { i.replaceWith(el("span", "", "sem imagem")); } };
  i.src = src; return i;
}
function act(label, cls, run, confirmText) {
  const b = el("button", cls, label);
  b.onclick = async () => {
    if (confirmText && !b.classList.contains("armed")) { b.classList.add("armed"); b.textContent = confirmText; setTimeout(() => { b.classList.remove("armed"); b.textContent = label; }, 4000); return; }
    b.disabled = true;
    try { await run(); } catch (e) { fail(e); b.disabled = false; }
  };
  return b;
}
function card(p) {
  const thumb = h("div", "thumb", p.thumb ? img(p.thumb, p.id, p.status === "generated" ? "g" : "o") : el("span", "", p.status === "removed" ? "removida" : "sem imagem"));
  if (p.status !== "removed") thumb.onclick = () => openDetail(p.id);
  const eligibleNow = /^elegível/.test(p.why);
  const c = h("div", "card", thumb, h("div", "body",
    h("div", "row", el("span", "chip " + p.status, p.status), p.is_test ? el("span", "chip test", "teste") : null,
      p.is_rio == null ? null : el("span", "flag" + (p.is_rio ? "" : " no"), p.is_rio ? "rio ✓" : "rio ✗"),
      p.ok == null ? null : el("span", "flag" + (p.ok ? "" : " no"), p.ok ? "seguro ✓" : "seguro ✗"),
      el("span", "when", when(p.created_at))),
    score("fios", p.score_wires, "var(--pink)"), score("caos", p.score_chaos, "var(--sun)"), score("beleza", p.score_beauty, "var(--lime)"),
    p.caption ? el("div", "caption", "“" + p.caption + "”") : null,
    el("div", "why" + (eligibleNow ? "" : " no"), "por quê: " + p.why),
    p.critique_score == null ? null : el("div", "why" + (p.needs_review ? " no" : ""), "autocrítica (Jev, prompt v" + (p.gen_prompt_version ?? 1) + "): " + p.critique_score + "/10" + (p.needs_review ? " · revisar: " + (JSON.parse(p.critique).flags ?? []).join(", ") : " ✓")),
    p.error ? el("div", "error", p.error) : null,
    p.raw ? h("details", "", el("summary", "", "resposta crua da IA"), el("pre", "", pretty(p.raw))) : null,
    h("div", "actions",
      p.status === "removed" ? null : act("Remover", "del", () => run("remove", p, c), "Apagar de vez?"),
      ["queued", "classified", "generated", "failed"].includes(p.status) ? act("Rejeitar", "", () => run("reject", p, c)) : null,
      ["queued", "rejected", "failed"].includes(p.status) ? act("Aprovar", "", () => run("approve", p, c)) : null,
      ["classified", "failed"].includes(p.status) ? act("Gerar agora", "gen", () => run("generate_now", p, c), "Pago: confirmar?") : null,
      p.status === "removed" ? null : act("Reavaliar", "", () => run("reclassify", p, c), "Usa 1 visão: ok?"))));
  return c;
}
async function run(name, p, node) {
  const r = await tool(name, { id: p.id });
  if (r.result && !["generated", "ok"].includes(r.result)) fail(name + ": " + r.result);
  if (r.photo) node.replaceWith(card({ ...r.photo, thumb: p.thumb && r.photo.status !== "removed" ? p.thumb : null }));
}
async function openDetail(id) {
  const r = await tool("get_submission", { id }).catch(fail); if (!r) return;
  const box = $("dlgBody"); box.replaceChildren();
  const pair = h("div", "pair", r.images.original ? img(r.images.original, id, "o") : el("div", "empty", "sem original"), r.images.generated ? img(r.images.generated, id, "g") : el("div", "empty", "ainda não gerada"));
  box.append(pair, h("details", "", el("summary", "", "registro completo"), el("pre", "", JSON.stringify(r.photo, null, 2))));
  $("dlg").showModal();
}
$("dlgClose").onclick = () => $("dlg").close();

async function loadFila(append = false) {
  if (!append) offset = 0;
  const args = { limit: PAGE, offset };
  if ($("status").value) args.status = $("status").value;
  if ($("test").value) args.is_test = $("test").value === "true";
  const r = await tool("list_submissions", args);
  $("budget").textContent = "hoje · gerações " + r.today.gen + "/" + r.caps.gen + " · visão " + r.today.upload + "/" + r.caps.upload + (r.keys.openrouter ? "" : " · sem OPENROUTER_API_KEY");
  if (!append) $("cards").replaceChildren();
  $("cards").append(...r.photos.map(card));
  if (!$("cards").children.length) $("cards").append(el("div", "empty", "nada por aqui"));
  offset += r.photos.length; $("more").hidden = r.photos.length < PAGE;
}
$("status").onchange = $("test").onchange = () => loadFila().catch(fail);
$("more").onclick = () => loadFila(true).catch(fail);

const NS = "http://www.w3.org/2000/svg";
const svg = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };
/** Stacked bars per day. */
function bars(series, keys) {
  const W = 600, H = 160, pad = 18, bw = (W - pad * 2) / series.length;
  const max = Math.max(1, ...series.map((d) => keys.reduce((n, [k]) => n + (d[k] || 0), 0)));
  const s = svg("svg", { viewBox: "0 0 " + W + " " + H, preserveAspectRatio: "none", role: "img" });
  series.forEach((d, i) => {
    let y = H - pad;
    for (const [k, color] of keys) {
      const v = d[k] || 0; if (!v) continue;
      const hgt = (v / max) * (H - pad * 2); y -= hgt;
      const r = svg("rect", { x: pad + i * bw + 1, y, width: Math.max(1, bw - 2), height: hgt, fill: color, rx: 2 });
      r.append(svg("title", {})); r.firstChild.textContent = d.day + " · " + k + ": " + v; s.append(r);
    }
  });
  const lbl = (i, anchor) => { const t = svg("text", { x: anchor === "end" ? W - pad : pad, y: H - 4, fill: "#a9c7b8", "font-size": 10, "text-anchor": anchor }); t.textContent = series[i]?.day.slice(5) ?? ""; return t; };
  const top = svg("text", { x: pad, y: 12, fill: "#a9c7b8", "font-size": 10 }); top.textContent = "máx " + max;
  s.append(lbl(0, "start"), lbl(series.length - 1, "end"), top);
  return s;
}
const legend = (keys) => h("div", "legend", ...keys.map(([k, c]) => { const i = el("i"); i.style.background = c; return h("span", "", i, k); }));
async function loadAnalytics() {
  const r = await tool("analytics", { days: 30 });
  const t = r.totals, kpi = (v, l) => h("div", "kpi", el("b", "", v), el("span", "", l));
  const up = [["classified", "#2ec4ff"], ["rejected", "#ff3d8b"], ["failed", "#ffd23f"], ["queued", "#a9c7b8"], ["removed", "#555"]];
  const gen = [["generated", "#c6ff3d"], ["gen_units", "#1d5c47"]];
  const pix = [["pix_paid", "#c6ff3d"], ["pix_unpaid", "#a9c7b8"]];
  const pixSeries = r.series.map((d) => ({ day: d.day, pix_paid: d.pix_paid, pix_unpaid: Math.max(0, d.pix_created - d.pix_paid) }));
  const genSeries = r.series.map((d) => ({ day: d.day, generated: d.generated, gen_units: Math.max(0, d.gen_units - d.generated) }));
  $("analytics").replaceChildren(
    orMeter(r.openrouter),
    h("div", "kpis", kpi(t.uploads, "envios (30d)"), kpi(t.generated, "geradas"), kpi(t.rejected, "rejeitadas"), kpi(t.failed, "falhas"),
      kpi(r.today.gen + "/" + r.caps.gen, "gerações hoje"), kpi(r.today.upload + "/" + r.caps.upload, "visão hoje"),
      kpi("US$ " + r.spend.usd.toFixed(2), "gasto estimado (" + r.spend.gen_units + " × US$ " + r.spend.per_image_usd + ")"),
      kpi(r.pix.paid + "/" + r.pix.created, "Pix pagos / gerados"), kpi("R$ " + r.pix.paid_brl.toFixed(2), "doado (30d)")),
    el("h2", "", "envios por dia (status atual)"), bars(r.series, up), legend(up),
    el("h2", "", "gerações por dia"), bars(genSeries, gen), legend([["geradas", "#c6ff3d"], ["chamadas sem imagem", "#1d5c47"]]),
    el("h2", "", "Pix por dia"), bars(pixSeries, pix), legend([["pagos", "#c6ff3d"], ["gerados sem pagamento", "#a9c7b8"]]),
    el("h2", "", "trocas antes/depois por dia · " + t.switches + " em 30d"), bars(r.series, [["switches", "#2ec4ff"]]),
    el("h2", "", "trocas por foto (todas as datas)"), switchTable(r.switch_photos),
    el("div", "note", "Gasto é estimativa: chamadas pagas tentadas × preço de lista, não a fatura do OpenRouter. Pix pago = confirmado pelo webhook da AbacatePay."));
}

/** Real OpenRouter key usage vs its limit (cron snapshot), with a warning from 80%. */
function orMeter(o) {
  if (!o) return el("div", "note", "OpenRouter: sem leitura ainda (o cron lê a cada hora)");
  const m = Object.assign(el("meter"), { min: 0, max: o.limit_usd || 1, low: (o.limit_usd || 1) * 0.8, high: (o.limit_usd || 1) * 0.95, optimum: 0, value: o.usage_usd });
  m.style.cssText = "width:100%;height:14px";
  const usd = (v) => "US$ " + v.toFixed(2).replace(".", ",");
  const txt = "OpenRouter: " + usd(o.usage_usd) + (o.limit_usd ? " de " + usd(o.limit_usd) + " (" + String(o.pct).replace(".", ",") + "%)" : " (sem limite)") + " · lido " + stamp(o.at);
  return h("div", o.level ? "orwarn" : "", el("div", "", (o.level ? "atenção: passou de " + o.level + "% · " : "") + txt), m);
}

/** Per-photo switches: click a header to sort (desc). */
function switchTable(rows) {
  if (!rows.length) return el("div", "empty", "nenhuma troca registrada ainda");
  const cols = [["switches", "trocas"], ["devices", "aparelhos"], ["avg", "média/aparelho"], ["likes", "curtidas"]];
  const body = el("tbody");
  const th = ([k, l]) => { const n = el("th", "", l); n.dataset.k = k; n.onclick = () => draw(k); return n; };
  const head = h("tr", "", el("th", "", "foto"), el("th", "", "legenda"), ...cols.map(th));
  const draw = (by) => {
    for (const c of head.querySelectorAll("th[data-k]")) c.dataset.k === by ? c.setAttribute("aria-sort", "descending") : c.removeAttribute("aria-sort");
    body.replaceChildren(...[...rows].sort((a, b) => b[by] - a[by]).map((p) => h("tr", "",
      h("td", "", p.thumb ? img(p.thumb, p.id, "g") : el("span", "", "–")), el("td", "cap", p.caption || p.id),
      ...cols.map(([c]) => el("td", "", String(p[c]).replace(".", ","))))));
  };
  draw("switches");
  return h("table", "sw", h("thead", "", head), body);
}

let pixOffset = 0;
const brl = (v) => "R$ " + v.toFixed(2).replace(".", ",");
const stamp = (t) => (t ? new Date(t).toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "–");
const PIX_LABEL = { paid: "pago", pending: "pendente", expired: "expirado" };
async function loadPix(append = false) {
  if (!append) pixOffset = 0;
  const args = { limit: PAGE, offset: pixOffset, include_test: $("pixTest").value === "true" };
  if ($("pixStatus").value) args.status = $("pixStatus").value;
  const r = await tool("list_donations", args), t = r.totals, kpi = (v, l) => h("div", "kpi", el("b", "", v), el("span", "", l));
  $("pixKpis").replaceChildren(kpi(t.generated, "Pix gerados"), kpi(t.paid, "pagos"), kpi(String(t.conversion_pct).replace(".", ",") + "%", "conversão"),
    kpi(brl(t.paid_today_brl), "doado hoje"), kpi(brl(t.paid_brl), "doado (total)"));
  const m = (Date.now() - r.webhook.last_at) / 60000;
  $("hook").textContent = "último webhook: " + (!r.webhook.last_at ? "nunca" : m < 1 ? "agora" : m < 60 ? "há " + Math.floor(m) + " min" : m < 1440 ? "há " + Math.floor(m / 60) + " h" : "há " + Math.floor(m / 1440) + " d");
  $("hook").title = r.webhook.count + " eventos verificados";
  if (!append) $("pixRows").replaceChildren();
  $("pixRows").append(...r.donations.map((d) => h("tr", "", el("td", "", brl(d.amount_cents / 100)),
    h("td", "", el("span", "chip " + d.status, PIX_LABEL[d.status] ?? d.status), " ", d.is_test ? el("span", "chip test", "teste") : null),
    el("td", "", stamp(d.created_at)), el("td", "", stamp(d.paid_at)))));
  if (!$("pixRows").children.length) $("pixRows").append(h("tr", "", Object.assign(el("td", "empty", "nenhum Pix"), { colSpan: 4 })));
  pixOffset += r.donations.length; $("pixMore").hidden = r.donations.length < PAGE;
}
$("pixStatus").onchange = $("pixTest").onchange = () => loadPix().catch(fail);
$("pixMore").onclick = () => loadPix(true).catch(fail);

const loaders = { fila: () => loadFila(), analytics: loadAnalytics, pix: () => loadPix() };
const loaded = new Set();
function show(name, force) {
  tab = name; $("err").textContent = "";
  for (const b of document.querySelectorAll("nav button")) b.setAttribute("aria-selected", String(b.dataset.tab === name));
  for (const k in loaders) $(k).hidden = k !== name;
  if (force || !loaded.has(name)) { loaded.add(name); loaders[name]().catch(fail); }
}
for (const b of document.querySelectorAll("nav button")) b.onclick = () => show(b.dataset.tab);
$("refresh").onclick = () => show(tab, true);

(async () => {
  await rpc("ui/initialize", { appInfo: { name: "riosemfio-admin", version: "1.0.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" });
  post({ method: "ui/notifications/initialized", params: {} });
  new ResizeObserver(() => post({ method: "ui/notifications/size-changed", params: { height: Math.max(640, document.documentElement.scrollHeight) } })).observe(document.body);
  show("fila");
})().catch(fail);
</script></body></html>`;
