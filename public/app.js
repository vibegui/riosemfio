// Rio sem Fio: upload, gallery, Pix modal. No framework on purpose: one page.
const $ = (s, el = document) => el.querySelector(s);

// ---------- gallery ----------
const STATUS = {
  queued: "Recebida! A IA tá olhando tua foto…",
  classified: "Aprovada! Entrou na fila. As mais impressionantes viram imagem primeiro, até o limite do dia.",
  generated: "Já virou imagem! Olha na galeria.",
  rejected: "Valeu! Essa não entrou: precisa ser rua do Rio, com fio aparente e sem rosto em destaque.",
  failed: "A IA engasgou com essa. Tenta outra foto?",
};

async function loadGallery() {
  const r = await fetch("/api/gallery").then((r) => r.json()).catch(() => null);
  if (!r) return;
  $("#cap").textContent = r.cap;
  $("#today").textContent = `Hoje: ${r.today} de ${r.cap}.`;
  $("#empty").hidden = r.photos.length > 0;
  $("#gallery").replaceChildren(...r.photos.map(card));
}

function card(p) {
  const fig = document.createElement("figure");
  fig.className = "card";
  fig.innerHTML = `<div class="ba" tabindex="0" role="slider" aria-label="Comparar antes e depois"
      aria-valuemin="0" aria-valuemax="100">
      <img class="before" loading="lazy" alt="Antes: foto original com fios">
      <img class="after" loading="lazy" alt="Depois: a mesma foto sem fios">
      <span class="bar"></span><span class="knob" aria-hidden="true"></span>
      <span class="lbl l1">antes</span><span class="lbl l2">depois</span>
    </div>
    <div class="seg" role="group" aria-label="Ver foto">
      <button type="button" data-x="100">Antes</button><button type="button" data-x="0">Depois</button>
    </div>
    <figcaption><span class="cap"></span><span class="tags"></span></figcaption>`;
  $(".before", fig).src = `/img/o/${p.id}`;
  $(".after", fig).src = `/img/g/${p.id}`;
  $(".cap", fig).textContent = p.caption || "Rio de Janeiro";
  $(".tags", fig).textContent = `fio ${p.score_wires}/10`;
  if (p.credit) {
    const a = Object.assign(document.createElement("a"), { className: "credit", textContent: p.credit, target: "_blank", rel: "noopener" });
    if (p.credit_url) a.href = p.credit_url;
    fig.append(a);
  }
  compare(fig);
  return fig;
}

/** Before/after: drag the divider, tap the photo or the Antes/Depois buttons to flip. x = % of "antes" showing. */
function compare(fig) {
  const ba = $(".ba", fig);
  const btns = fig.querySelectorAll(".seg button");
  let x = 50;
  const set = (v, anim) => {
    x = Math.max(0, Math.min(100, Math.round(v)));
    ba.classList.toggle("anim", !!anim);
    ba.style.setProperty("--x", x + "%");
    ba.setAttribute("aria-valuenow", x);
    ba.setAttribute("aria-valuetext", x === 100 ? "antes" : x === 0 ? "depois" : `${100 - x}% depois`);
    btns.forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.x) === x)));
  };
  const flip = () => set(x === 0 ? 100 : 0, true);
  set(50);

  btns.forEach((b) => b.addEventListener("click", () => set(Number(b.dataset.x), true)));

  // Tap = flip, horizontal drag = slide. touch-action: pan-y keeps vertical scroll native.
  let start = null, dragging = false;
  const at = (e) => ((e.clientX - ba.getBoundingClientRect().left) / ba.clientWidth) * 100;
  ba.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    start = e.clientX;
    dragging = false;
  });
  ba.addEventListener("pointermove", (e) => {
    if (start === null) return;
    if (!dragging && Math.abs(e.clientX - start) < 6) return;
    if (!dragging) (dragging = true), ba.setPointerCapture(e.pointerId), ba.classList.add("drag");
    set(at(e));
  });
  const end = (e) => {
    if (start !== null && !dragging && e.type === "pointerup") flip();
    start = null;
    dragging = false;
    ba.classList.remove("drag");
  };
  ba.addEventListener("pointerup", end);
  ba.addEventListener("pointercancel", end);

  ba.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 20 : 5;
    const k = { ArrowLeft: x - step, ArrowDown: x - step, ArrowRight: x + step, ArrowUp: x + step, Home: 0, End: 100 }[e.key];
    if (k !== undefined) set(k, e.key === "Home" || e.key === "End");
    else if (e.key === "Enter" || e.key === " ") flip();
    else return;
    e.preventDefault();
  });
}

// ---------- upload ----------
const msg = (t) => ($("#up-msg").textContent = t);

/** Shrink to <=1600px JPEG in the browser: faster on 4G and cheaper for the vision model. */
async function shrink(file) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const cv = document.createElement("canvas");
    cv.width = Math.round(bmp.width * k);
    cv.height = Math.round(bmp.height * k);
    cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
    return await new Promise((res) => cv.toBlob((b) => res(b || file), "image/jpeg", 0.88));
  } catch {
    return file; // HEIC etc: let the server decide
  }
}

async function upload(file) {
  if (!file) return;
  if (!/^image\//.test(file.type)) return msg("Isso não parece uma foto.");
  msg("Enviando…");
  const fd = new FormData();
  fd.append("photo", await shrink(file), "foto.jpg");
  const r = await fetch("/api/upload", { method: "POST", body: fd });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return msg(j.error || "Deu ruim no envio. Tenta de novo?");
  msg(STATUS.queued);
  poll(j.id, 0);
}

async function poll(id, n) {
  if (n > 20) return msg("Recebida! A análise tá demorando; tua foto segue na fila.");
  await new Promise((r) => setTimeout(r, 2500));
  const j = await fetch(`/api/photo/${id}`).then((r) => r.json()).catch(() => ({}));
  if (!j.status || j.status === "queued") return poll(id, n + 1);
  msg(STATUS[j.status] || STATUS.queued);
  if (j.status === "classified") setTimeout(openPix, 1500);
}

$("#file").addEventListener("change", (e) => upload(e.target.files[0]));
const drop = $("#up");
drop.addEventListener("dragover", (e) => (e.preventDefault(), drop.classList.add("over")));
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  upload(e.dataTransfer.files[0]);
});

// ---------- Pix ----------
const dlg = $("#pix");
const view = (v) => dlg.querySelectorAll("[data-v]").forEach((el) => (el.hidden = el.dataset.v !== v));
function openPix() {
  view("inicio");
  if (!dlg.open) dlg.showModal();
}
document.querySelectorAll("[data-open-pix]").forEach((b) => b.addEventListener("click", openPix));
dlg.addEventListener("click", (e) => {
  const t = e.target;
  if (t === dlg || t.closest("[data-fecha]")) dlg.close();
  else if (t.dataset.ir) view(t.dataset.ir);
  else if (t.dataset.reais) pix(Number(t.dataset.reais));
});
$("#pix-outro").addEventListener("submit", (e) => {
  e.preventDefault();
  pix(Number($("input", e.target).value));
});

async function pix(reais) {
  if (!(reais >= 1 && reais <= 1000)) return;
  view("carregando");
  const r = await fetch("/api/pix", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reais }),
  }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (j.soon) return view("breve");
  if (!r || !r.ok) {
    $("#pix-err").textContent = j.error || "O Pix não respondeu. Tenta de novo?";
    return view("erro");
  }
  $("#pix-val").textContent = `R$ ${reais}`;
  $("#pix-qr").src = j.qr;
  $("#pix-code").textContent = j.brCode;
  $("#pix-copy").textContent = "Copiar Pix copia e cola";
  view("qr");
}
$("#pix-copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("#pix-code").textContent);
  $("#pix-copy").textContent = "Copiado! Agora cola no app do banco";
});

loadGallery();
