// Rio sem Fio: upload, gallery, Pix modal. No framework on purpose: one page.
const $ = (s, el = document) => el.querySelector(s);

// ---------- gallery ----------
const moreBtn = $("#more");
const gallery = { sort: "recent", next: null, seq: 0, busy: false };

/** First page of the current sort (more = false) or the next page. Button-driven only: no auto-paging loop. */
async function loadGallery(options, more = false) {
  if (more && (gallery.busy || !gallery.next)) return;
  const seq = ++gallery.seq;
  gallery.busy = moreBtn.disabled = true;
  const qs = new URLSearchParams({ sort: gallery.sort, limit: "12" });
  if (more) qs.set("cursor", gallery.next);
  const r = await fetch(`/api/gallery?${qs}`, options).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (seq !== gallery.seq) return; // sort changed meanwhile
  gallery.busy = moreBtn.disabled = false;
  if (!r) {
    if (more) moreBtn.textContent = "Não carregou. Tenta de novo";
    return;
  }
  gallery.next = r.next;
  const cards = r.photos.map((p) => card(p));
  if (more) $("#gallery").append(...cards);
  else {
    $("#empty").hidden = r.photos.length > 0;
    $("#gallery").replaceChildren(...cards);
  }
  moreBtn.hidden = !r.next;
  moreBtn.textContent = "Ver mais fotos";
}
moreBtn.addEventListener("click", () => loadGallery(undefined, true));
document.querySelectorAll(".sort button").forEach((b) =>
  b.addEventListener("click", () => {
    if (gallery.sort === b.dataset.sort) return;
    gallery.sort = b.dataset.sort;
    document.querySelectorAll(".sort button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    loadGallery();
  }),
);

// ---------- likes: liked set on this device, one vote per device on the server ----------
const store = (k, v) => {
  try {
    if (v === undefined) return localStorage.getItem(k);
    localStorage.setItem(k, v);
  } catch {}
};
const liked = new Set((() => {
  try { return JSON.parse(store("riosemfio:liked")) || []; } catch { return []; }
})());
let clientId = store("riosemfio:client");
if (!clientId) store("riosemfio:client", (clientId = crypto.randomUUID()));

function showLike(fig, p) {
  const on = liked.has(p.id);
  const n = Math.max(p.like_count || 0, +on); // a cached gallery may not count our own like yet
  const btn = $(".like", fig);
  btn.setAttribute("aria-pressed", String(on));
  btn.setAttribute("aria-label", `${on ? "Curtida" : "Curtir"} (${n} ${n === 1 ? "curtida" : "curtidas"})`);
  $(".n", btn).textContent = n || "";
}

/** Optimistic: flip now, roll back if the server says no. One request in flight per card. */
async function setLike(fig, p, on) {
  if (fig.liking || liked.has(p.id) === on) return;
  fig.liking = true;
  const prev = p.like_count || 0;
  const apply = (v, n) => {
    v ? liked.add(p.id) : liked.delete(p.id);
    p.like_count = n;
    store("riosemfio:liked", JSON.stringify([...liked].slice(-500)));
    showLike(fig, p);
  };
  apply(on, Math.max(0, prev + (on ? 1 : -1)));
  const r = await fetch(`/api/like/${encodeURIComponent(p.id)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: clientId, liked: on }),
  }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  fig.liking = false;
  if (r) apply(on, r.count);
  else apply(!on, prev);
}

// ---------- switch analytics: before/after flips per photo, batched (≤ 1 request / 5 s, plus one beacon on hide) ----------
const switches = {};
let switchTimer = 0;
function trackSwitch(id) {
  switches[id] = (switches[id] || 0) + 1;
  switchTimer ||= setTimeout(flushSwitches, 5000);
}
function flushSwitches() {
  clearTimeout(switchTimer);
  switchTimer = 0;
  const ids = Object.keys(switches);
  if (!ids.length) return;
  const body = JSON.stringify({ client_id: clientId, switches: { ...switches } });
  ids.forEach((id) => delete switches[id]);
  try { navigator.sendBeacon("/api/events", new Blob([body], { type: "application/json" })); } catch {} // best effort, never retried
}
addEventListener("pagehide", flushSwitches);
document.addEventListener("visibilitychange", () => document.hidden && flushSwitches());

function popHeart(fig) {
  const pop = $(".pop", fig);
  pop.classList.remove("show");
  void pop.offsetWidth; // restart the animation
  pop.classList.add("show");
}

const HEART = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5l-1.45-1.32C5.4 14.5 2 11.4 2 7.6 2 4.5 4.4 2.1 7.5 2.1c1.74 0 3.41.81 4.5 2.09 1.09-1.28 2.76-2.09 4.5-2.09 3.1 0 5.5 2.4 5.5 5.5 0 3.8-3.4 6.9-8.55 11.58L12 20.5z"/></svg>`;

function card(p, { eager = false } = {}) {
  const fig = document.createElement("figure");
  fig.className = "card";
  fig.innerHTML = `<div class="ba" tabindex="0" role="slider" aria-label="Comparar antes e depois"
      aria-valuemin="0" aria-valuemax="100">
      <img class="before" loading="lazy" alt="Antes: foto original com fios">
      <img class="after" loading="lazy" alt="Depois: a mesma foto sem fios">
      <span class="bar"></span><span class="knob" aria-hidden="true"></span>
      <span class="lbl l1">antes</span><span class="lbl l2">depois</span>
      <span class="pop" aria-hidden="true">${HEART}</span>
      <button type="button" class="copy-link" aria-label="Copiar link da foto"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"/></svg><span>Copiar link</span></button>
    </div>
    <div class="seg" role="group" aria-label="Ver foto">
      <button type="button" data-x="100">Antes</button><button type="button" data-x="0">Depois</button>
    </div>
    <figcaption><span class="cap"></span><span class="tags"></span>
      <button type="button" class="like" aria-pressed="false">${HEART}<span class="n"></span></button></figcaption>`;
  const id = encodeURIComponent(p.id);
  const link = $(".copy-link", fig), label = $("span", link);
  for (const t of ["pointerdown", "pointerup", "dblclick", "keydown"]) link.addEventListener(t, (e) => e.stopPropagation()); // not a slider tap
  link.onclick = async () => {
    const url = `${location.origin}/f/${id}`;
    try { await navigator.clipboard.writeText(url); label.textContent = "Link copiado!"; link.classList.add("done"); }
    catch { prompt("Copia o link:", url); }
    setTimeout(() => ((label.textContent = "Copiar link"), link.classList.remove("done")), 2200);
    trackShare(p.id);
  };
  for (const [selector, version] of [[".before", "o"], [".after", "g"]]) {
    const img = $(selector, fig);
    if (eager) img.loading = "eager";
    img.src = `/img/${version}/${id}`;
  }
  const before = $(".before", fig); // the feed post takes its photo's width (.gallery .card in style.css)
  before.addEventListener("load", () => fig.style.setProperty("--r", before.naturalWidth / before.naturalHeight), { once: true });
  $(".cap", fig).textContent = p.caption || "Rio de Janeiro";
  if (p.score_wires != null) $(".tags", fig).textContent = `fio ${p.score_wires}/10`;
  const credit = photoCredit(p);
  if (credit) fig.append(credit);
  showLike(fig, p);
  $(".like", fig).addEventListener("click", () => setLike(fig, p, !liked.has(p.id)));
  // Double tap / double click = like (never unlike), like Instagram.
  compare(fig, () => (popHeart(fig), setLike(fig, p, true)), () => trackSwitch(p.id));
  return fig;
}

function photoCredit(photo) {
  if (!photo.credit) return null;
  const link = Object.assign(document.createElement("a"), {
    className: "credit", textContent: photo.credit, target: "_blank", rel: "noopener",
  });
  if (photo.credit_url) link.href = photo.credit_url;
  return link;
}

/** Before/after: drag the divider or use the Antes/Depois buttons. x = % of "antes" showing.
 *  Tap = flip. Double tap = like, without flipping: a tap waits DOUBLE_MS after lifting the finger for a second
 *  touch, and the second touch cancels the flip on pointerdown (gaps in a real double tap are ~100–150 ms).
 *  onSwitch fires when the side mostly showing (antes > 50 > depois) changes: button, keyboard, or a drag of ≥ 10%. */
const DOUBLE_MS = 200;
function compare(fig, onDouble, onSwitch) {
  const ba = $(".ba", fig);
  fitPhoto(ba);
  const btns = fig.querySelectorAll(".seg button");
  let x = 100; // start on "antes": the first tap reveals the transformation
  const set = (v, anim) => {
    x = Math.max(0, Math.min(100, Math.round(v)));
    ba.classList.toggle("anim", !!anim);
    ba.style.setProperty("--x", x + "%");
    ba.setAttribute("aria-valuenow", x);
    ba.setAttribute("aria-valuetext", x === 100 ? "antes" : x === 0 ? "depois" : `${100 - x}% depois`);
    btns.forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.x) === x)));
  };
  // "depois" starts fully clipped, so browsers put off fetching/decoding it until it shows: the reveal animated
  // over a blank. Decode it as soon as "antes" is in, and never start the reveal before it is ready.
  const before = $(".before", fig), after = $(".after", fig);
  let afterReady = null;
  const ready = () => (afterReady ??= ((after.loading = "eager"), after.decode().catch(() => {})));
  if (before.complete) ready(); else before.addEventListener("load", ready, { once: true });
  const flip = () => (x === 0 ? Promise.resolve(set(100, true)) : ready().then(() => set(0, true)));
  set(100);
  let shown = "antes"; // side last counted; the first reveal of "depois" counts
  const commit = () => {
    const side = x > 50 ? "antes" : x < 50 ? "depois" : null;
    if (side && side !== shown) (shown = side), onSwitch?.();
  };

  btns.forEach((b) => b.addEventListener("click", () => (b.dataset.x === "0" ? ready() : Promise.resolve()).then(() => (set(Number(b.dataset.x), true), commit()))));

  // Tap = flip, double tap = like, horizontal drag = slide. touch-action: pan-y keeps vertical scroll native.
  let start = null, dragging = false, dragFrom = 100, tapTimer = 0, second = false;
  const at = (e) => ((e.clientX - ba.getBoundingClientRect().left) / ba.clientWidth) * 100;
  ba.addEventListener("pointerdown", (e) => {
    if (e.button || !e.isPrimary) return;
    start = { id: e.pointerId, x: e.clientX, y: e.clientY };
    dragging = false;
    second = !!tapTimer;
    if (second) (clearTimeout(tapTimer), (tapTimer = 0)); // second touch: no flip
  });
  ba.addEventListener("pointermove", (e) => {
    if (start?.id !== e.pointerId) return;
    if (!dragging) {
      // A scroll can drift sideways before the browser sends pointercancel.
      const dx = Math.abs(e.clientX - start.x), dy = Math.abs(e.clientY - start.y);
      if (Math.max(dx, dy) < 6) return;
      if (dy >= dx) {
        start = null;
        return;
      }
      dragging = true;
      dragFrom = x;
      ba.setPointerCapture(e.pointerId);
      ba.classList.add("drag");
    }
    set(at(e));
  });
  const end = (e) => {
    if (start?.id !== e.pointerId) return;
    if (dragging) {
      if (e.type === "pointercancel") set(dragFrom);
      else if (Math.abs(x - dragFrom) >= 10) commit(); // tiny drags never count
    } else if (e.type === "pointerup") {
      if (second) onDouble?.();
      else if (!onDouble) flip().then(commit);
      else tapTimer = setTimeout(() => ((tapTimer = 0), flip().then(commit)), DOUBLE_MS);
    }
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
    commit();
    e.preventDefault();
  });
}

// ---------- upload ----------
const progress = $("#upload-progress");
const uploadCopy = $(".upload-copy", progress);
const uploadTitle = $("#up-title");
const uploadSub = $("#up-sub");
const uploadMessage = $("#up-msg");
const uploadMessageSr = $("#up-msg-sr");
const uploadThumbnail = $("#upload-thumbnail");
const uploadTrack = $(".upload-steps", progress);
const uploadSteps = [...uploadTrack.children];
const uploadStepDetails = uploadSteps.map((step) => $(".upload-step-detail", step));
const uploadAgain = $("#upload-again");
const uploadAgainLabel = $("#upload-again-label");
const fileInput = $("#file");
const photoResult = $("#photo-result");
const openResult = $("#open-photo-result");
const reduceUploadMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const PHOTO_STORAGE_KEY = "riosemfio:photo";
// Short title + sub live in the chip; the longer note only shows in the queue and error states.
// *text* is rendered bold. step: index of the current bar (4 = all done); bad: current bar is the one that stopped.
const PHOTO_STATUS = {
  uploading: { step: 0, pending: true, title: "Enviando sua foto", sub: "Leva uns segundinhos" },
  queued: { step: 1, pending: true, title: "Conferindo sua foto", sub: "Rua do Rio, fio à vista?" },
  // Approved: the server says which queue (api queue: now | soon | later); see displayStatus().
  generating: { step: 2, pending: true, title: "Tirando os fios da sua rua…", sub: "Fica aqui, leva uns 20 segundinhos" },
  classified: {
    step: 2, pending: true, title: "Sua foto tá na fila", sub: "*Fica pronta em breve*",
    message: "Sua foto foi aprovada e entra na próxima leva. *Pode fechar a página:* ela fica salva neste aparelho e aparece aqui quando você voltar.",
  },
  later: {
    step: 2, pending: true, title: "Fica pronta amanhã", sub: "*Sua foto foi aprovada*",
    message: "Hoje a gente já tirou o fio de todas as fotos que dava. A sua é das primeiras de amanhã. *Pode fechar a página:* ela fica salva neste aparelho e aparece aqui quando você voltar.",
  },
  generated: { step: 4, title: "Fio sumiu!", sub: "Sua foto ficou pronta" },
  rejected: {
    step: 1, bad: true, again: "Mandar outra foto", title: "Essa não entrou", sub: "Precisa de rua do Rio com fio",
    message: "Valeu! Manda uma foto de rua do Rio com fios visíveis e sem rosto em destaque.",
  },
  failed: {
    step: 2, bad: true, again: "Enviar de novo", title: "O processamento parou", sub: "Erro do nosso lado",
    message: "Não conseguimos processar essa foto. Tenta mandar de novo ou escolhe outra.",
  },
  missing: { step: -1, again: "Mandar outra foto", title: "Foto não encontrada", sub: "Ela não está mais disponível", message: "Quer mandar outra?" },
};
const EXTRA_STATUS = {
  restoring: { step: -1, title: "Buscando sua foto", sub: "Só um instante" },
  error: { step: -1, again: "Tentar de novo", title: "Não deu pra enviar", sub: "Confere a foto e tenta de novo" },
};
const STEP_DETAIL = { done: "concluída", now: "em andamento", bad: "parou aqui", todo: "aguardando" };
let trackedPhoto;
let pollTimer;
let pixTimer;
let uploading = false;
let readyPhoto;
let thumbnailUrl;

function setRichText(el, text) {
  if (el.dataset.text === text) return;
  el.dataset.text = text;
  el.replaceChildren(...text.split("*").map((part, i) => {
    if (!(i % 2)) return part;
    const bold = document.createElement("b");
    bold.textContent = part;
    return bold;
  }));
}

function showUploadStatus(status, message, completedStep) {
  const state = PHOTO_STATUS[status] || EXTRA_STATUS[status] || EXTRA_STATUS.error;
  const activeStep = completedStep ?? state.step;
  const changed = !progress.hidden && progress.dataset.state !== status;
  progress.hidden = false;
  progress.dataset.state = status;
  progress.classList.toggle("is-pending", Boolean(state.pending || status === "restoring"));
  uploadTrack.hidden = activeStep < 0;
  openResult.hidden = status !== "generated";
  uploadAgain.hidden = !state.again;
  if (state.again && uploadAgainLabel.textContent !== state.again) uploadAgainLabel.textContent = state.again;
  uploadSteps.forEach((step, index) => {
    const kind = index < activeStep ? "done" : index === activeStep ? (state.bad ? "bad" : "now") : "todo";
    step.dataset.step = kind;
    if (kind === "now" || kind === "bad") step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
    const detail = `: ${STEP_DETAIL[kind]}`;
    if (uploadStepDetails[index].textContent !== detail) uploadStepDetails[index].textContent = detail;
  });
  const text = message || state.message || "";
  if (uploadTitle.textContent !== state.title) uploadTitle.textContent = state.title;
  setRichText(uploadSub, state.sub);
  setRichText(uploadMessage, text);
  const spoken = text.replaceAll("*", "");
  if (uploadMessageSr.textContent !== spoken) uploadMessageSr.textContent = spoken;
  if (changed && progress.classList.contains("in-view") && !document.hidden) {
    // Reduced motion keeps the crossfade (it marks the change) and drops the movement.
    const from = reduceUploadMotion.matches ? { opacity: .55 } : { opacity: .55, transform: "translateY(4px)" };
    const to = reduceUploadMotion.matches ? { opacity: 1 } : { opacity: 1, transform: "translateY(0)" };
    uploadCopy.getAnimations().forEach((animation) => animation.cancel());
    uploadCopy.animate([from, to], { duration: 220, easing: "cubic-bezier(.16, 1, .3, 1)" });
  }
}

function showUploadThumbnail(url) {
  if (url) uploadThumbnail.src = url;
  else uploadThumbnail.removeAttribute("src");
  uploadThumbnail.hidden = !url;
}

// This device's uploads, newest first: [{ id, at, seen?, dismissed? }]. The first one drives the chip.
const PHOTOS_KEY = "riosemfio:photos";
const MAX_PHOTOS = 50;
function myPhotos() {
  try {
    const list = JSON.parse(localStorage.getItem(PHOTOS_KEY));
    if (Array.isArray(list)) return list.filter((p) => typeof p?.id === "string");
    const old = JSON.parse(localStorage.getItem(PHOTO_STORAGE_KEY)); // before the list: one photo only
    return typeof old?.id === "string" ? [{ id: old.id, at: Date.now(), seen: old.seen }] : [];
  } catch {
    return [];
  }
}

function saveMyPhotos(list) {
  list = list.slice(0, MAX_PHOTOS);
  try {
    localStorage.setItem(PHOTOS_KEY, JSON.stringify(list));
    localStorage.removeItem(PHOTO_STORAGE_KEY);
  } catch {
    // A sessão atual continua funcionando quando o navegador bloqueia armazenamento.
  }
  showEnviosButton(list);
}

const updateMyPhoto = (id, patch) => saveMyPhotos(myPhotos().map((p) => (p.id === id ? { ...p, ...patch } : p)));
const forgetMyPhoto = (id) => saveMyPhotos(myPhotos().filter((p) => p.id !== id));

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

async function upload(file, location) {
  if (!file || uploading) return;
  if (!/^image\//.test(file.type)) {
    showUploadStatus(trackedPhoto?.status || "error", "Isso não parece uma foto. Escolhe JPG, PNG ou WebP.");
    return;
  }
  uploading = true;
  fileInput.disabled = true;
  clearTimeout(pollTimer);
  clearTimeout(pixTimer);
  showUploadThumbnail();
  showUploadStatus("uploading");
  let nextThumbnail;
  try {
    const fd = new FormData();
    const image = await shrink(file);
    fd.append("photo", image, "foto.jpg");
    nextThumbnail = URL.createObjectURL(image);
    showUploadThumbnail(nextThumbnail);
    if (location) fd.append("location", JSON.stringify(location));
    const response = await fetch("/api/upload", { method: "POST", body: fd });
    const photo = await response.json().catch(() => ({}));
    if (!response.ok || typeof photo.id !== "string") {
      showUploadStatus(trackedPhoto?.status || "error", photo.error || "Deu ruim no envio. Tenta de novo?");
      return;
    }
    readyPhoto = null;
    if (thumbnailUrl) URL.revokeObjectURL(thumbnailUrl);
    thumbnailUrl = nextThumbnail;
    trackedPhoto = { id: photo.id, seen: false, newUpload: true, status: "queued" };
    saveMyPhotos([{ id: photo.id, at: Date.now(), seen: false }, ...myPhotos().filter((p) => p.id !== photo.id)]);
    showUploadStatus("queued");
  } catch {
    showUploadStatus(trackedPhoto?.status || "error", "Não deu pra enviar a foto. Tenta de novo?");
  } finally {
    if (nextThumbnail !== thumbnailUrl) {
      showUploadThumbnail(thumbnailUrl);
      if (nextThumbnail) URL.revokeObjectURL(nextThumbnail);
    }
    uploading = false;
    fileInput.value = "";
    fileInput.disabled = false;
    if (trackedPhoto && PHOTO_STATUS[trackedPhoto.status]?.pending) schedulePoll(trackedPhoto, 1500);
  }
}

// Every network loop has a cap: ~40 checks (a few minutes queued, ~15 min in line), then stop until the next visit.
const MAX_POLLS = 40;
function schedulePoll(photo, delay) {
  clearTimeout(pollTimer);
  photo.polls = (photo.polls || 0) + 1;
  if (photo.polls > MAX_POLLS) {
    showUploadStatus(photo.status, "Sua foto segue com a gente. Volta mais tarde pra ver o resultado.");
    progress.classList.remove("is-pending");
    return;
  }
  pollTimer = setTimeout(() => pollPhoto(photo), delay);
}

async function pollPhoto(photo) {
  if (photo !== trackedPhoto || uploading || photo.checking) return;
  photo.checking = true;
  let data;
  try {
    const response = await fetch(`/api/photo/${encodeURIComponent(photo.id)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout?.(8000),
    });
    if (response.status === 404) data = { status: "missing" };
    else if (response.ok) data = await response.json();
  } catch {
    // A próxima consulta tenta de novo sem reenviar a foto.
  } finally {
    photo.checking = false;
  }
  if (photo !== trackedPhoto || uploading) return;
  const status = displayStatus(data);
  if (!Object.hasOwn(PHOTO_STATUS, status)) {
    showUploadStatus(photo.status, "Sua foto foi recebida. Tentando atualizar o status…");
    schedulePoll(photo, 10000);
    return;
  }
  const lastStatus = photo.status;
  photo.status = status;
  // Shown once; the next visit starts clean instead of repeating a "não entrou" (it stays in Meus envios).
  if (status === "missing") forgetMyPhoto(photo.id);
  else if (status === "rejected" || status === "failed") updateMyPhoto(photo.id, { dismissed: true });
  showUploadStatus(status, undefined, status === "failed" ? PHOTO_STATUS[lastStatus].step : undefined);
  // Pix only when the photo has to wait: while it's generating, the result is the moment.
  const waiting = (s) => s === "classified" || s === "later";
  if (waiting(status) && !waiting(lastStatus) && photo.newUpload) {
    pixTimer = setTimeout(() => {
      if (photo === trackedPhoto && waiting(photo.status) && !uploading) openPix();
    }, 1500);
  }
  if (PHOTO_STATUS[status].pending) {
    if (lastStatus !== status || !photo.statusSince) photo.statusSince = Date.now();
    const settledInQueue = waiting(status) && Date.now() - photo.statusSince > 60000;
    const delay = document.hidden || settledInQueue ? 30000 : waiting(status) ? 8000 : status === "generating" ? 3000 : 2500;
    schedulePoll(photo, delay);
  } else {
    clearTimeout(pixTimer);
  }
  if (status === "generated") {
    readyPhoto = { ...data, id: photo.id };
    if (!photo.seen) showPhotoResult();
    loadGallery({ cache: "no-cache" });
    document.dispatchEvent(new CustomEvent("photo-ready", { detail: readyPhoto }));
  }
}

/** API status → chip state. An approved photo is generating (now), in line (soon) or waiting for tomorrow's cap (later). */
function displayStatus(data) {
  if (data?.status === "removed") return "missing";
  if (data?.status === "classified") return data.queue === "now" ? "generating" : data.queue === "later" ? "later" : "classified";
  return data?.status;
}

function showPhotoResult() {
  if (!readyPhoto || !showPhotoComparison(readyPhoto)) return;
  trackedPhoto.seen = true;
  updateMyPhoto(trackedPhoto.id, { seen: true });
}

function showPhotoComparison(photo) {
  if (photoResult.open || $("#pix").open || $("#photo-place").open || document.hidden) return false;
  $("#photo-result-comparison").replaceChildren(card(photo, { eager: true }));
  shareBar($("#photo-result-share"), photo.id);
  photoResult.showModal();
  return true;
}

openResult.addEventListener("click", showPhotoResult);
uploadAgain.addEventListener("click", () => {
  if (!fileInput.disabled) fileInput.click();
});
photoResult.addEventListener("close", () => {
  (photoResult.returnTo || openResult).focus({ preventScroll: true });
  photoResult.returnTo = null;
});
// Dismiss = hide the chip on this device (and on reload). Client-only: the photo keeps going on the server.
$("#dismiss-upload").addEventListener("click", () => {
  if (trackedPhoto) updateMyPhoto(trackedPhoto.id, { dismissed: true });
  clearTimeout(pollTimer);
  clearTimeout(pixTimer);
  trackedPhoto = readyPhoto = null;
  progress.hidden = true;
  enviosButton.focus({ preventScroll: true });
});
progress.classList.toggle("page-hidden", document.hidden);
document.addEventListener("visibilitychange", () => {
  progress.classList.toggle("page-hidden", document.hidden);
  if (document.hidden || !trackedPhoto || uploading) return;
  if (PHOTO_STATUS[trackedPhoto.status]?.pending) schedulePoll(trackedPhoto, 0);
  if (readyPhoto && !trackedPhoto.seen) showPhotoResult();
});
new IntersectionObserver(([entry]) => {
  progress.classList.toggle("in-view", entry.isIntersecting);
}).observe(progress);

function selectPhoto(file) {
  if (typeof stagePhoto === "function") stagePhoto(file);
  else upload(file);
}

fileInput.addEventListener("change", (e) => selectPhoto(e.target.files[0]));
const drop = $("#up");
drop.addEventListener("dragover", (e) => (e.preventDefault(), drop.classList.add("over")));
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  selectPhoto(e.dataTransfer.files[0]);
});

// ---------- Pix ----------
const dlg = $("#pix");
dlg.addEventListener("close", () => {
  if (readyPhoto && !trackedPhoto.seen) showPhotoResult();
});
const view = (v) => dlg.querySelectorAll("[data-v]").forEach((el) => (el.hidden = el.dataset.v !== v));
function openPix() {
  if (photoResult.open || $("#photo-place").open) return;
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

// ---------- Meus envios: this device's uploads, status fetched once per open (max 4 at a time) ----------
const enviosButton = $("#open-envios");
const envios = $("#envios");
const enviosList = $("#envios-list");
const ENVIO_STATUS = {
  queued: "Analisando", classified: "Na fila", generating: "Tirando os fios", later: "Na fila pra amanhã",
  generated: "Pronta", rejected: "Não deu dessa vez", failed: "Não deu dessa vez",
};

function showEnviosButton(list) {
  enviosButton.hidden = !list.length;
  $("#envios-count").textContent = list.length;
  enviosButton.setAttribute("aria-label", `Meus envios (${list.length})`);
}

function envioItem(photo) {
  const li = document.createElement("li");
  li.className = "envio";
  li.innerHTML = `<span class="upload-thumb envio-thumb"></span>
    <div class="envio-copy"><p class="envio-status">Buscando…</p><p class="envio-date"></p></div>
    <div class="envio-actions" hidden>
      <button type="button" class="pill lime envio-see">Ver</button>
      <button type="button" class="pill ghost envio-copy-link">Copiar link</button>
    </div>`;
  const at = new Date(photo.at);
  $(".envio-date", li).textContent = Number.isNaN(at.getTime()) ? "" :
    `Enviada ${at.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às ${at.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
  return li;
}

async function fillEnvio(li, photo) {
  let data;
  try {
    const response = await fetch(`/api/photo/${encodeURIComponent(photo.id)}`, { cache: "no-store", signal: AbortSignal.timeout?.(8000) });
    if (response.status === 404) data = { status: "removed" };
    else if (response.ok) data = await response.json();
  } catch {}
  const status = displayStatus(data);
  if (status === "missing") {
    forgetMyPhoto(photo.id);
    li.remove();
    if (!enviosList.children.length) envios.close();
    return;
  }
  li.dataset.status = status || "unknown";
  $(".envio-status", li).textContent = ENVIO_STATUS[status] || "Não consegui ver agora";
  if (status !== "generated") return;
  const thumb = Object.assign(document.createElement("img"), { src: `/img/g/${encodeURIComponent(photo.id)}`, alt: "", loading: "lazy" });
  thumb.onerror = () => thumb.remove();
  $(".envio-thumb", li).append(thumb);
  const actions = $(".envio-actions", li);
  const copy = $(".envio-copy-link", li);
  actions.hidden = false;
  $(".envio-see", li).setAttribute("aria-label", `Ver antes e depois da foto ${$(".envio-date", li).textContent.toLowerCase()}`);
  $(".envio-see", li).onclick = () => {
    envios.close();
    photoResult.returnTo = enviosButton;
    showPhotoComparison({ ...data, id: photo.id });
  };
  copy.onclick = async () => {
    const url = `${location.origin}/f/${encodeURIComponent(photo.id)}`;
    try { await navigator.clipboard.writeText(url); copy.textContent = "Link copiado!"; }
    catch { prompt("Copia o link:", url); }
    setTimeout(() => (copy.textContent = "Copiar link"), 2200);
    trackShare(photo.id);
  };
}

async function openEnvios() {
  if (envios.open) return;
  const list = myPhotos();
  const items = list.map(envioItem);
  enviosList.replaceChildren(...items);
  envios.showModal();
  let next = 0;
  const worker = async () => { while (next < list.length) { const i = next++; await fillEnvio(items[i], list[i]); } };
  await Promise.all(Array.from({ length: Math.min(4, list.length) }, worker));
}
enviosButton.addEventListener("click", openEnvios);
envios.addEventListener("click", (e) => {
  const r = envios.getBoundingClientRect(); // backdrop click: outside the box (padding is inside it)
  if (e.target === envios && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) envios.close();
});

loadGallery();
showEnviosButton(myPhotos());
const previousPhoto = myPhotos()[0];
if (previousPhoto && !previousPhoto.dismissed) {
  trackedPhoto = { id: previousPhoto.id, seen: previousPhoto.seen, status: "queued" };
  showUploadStatus("restoring");
  pollPhoto(trackedPhoto);
}
