// Share a generated photo (result modal on the home page and /f/:id): native share sheet, WhatsApp, copy link.
// Each share is one best-effort beacon to /api/events ({ shares: { id: 1 } }), never retried.
const SHARE_TEXT = "Imagina essa rua do Rio sem fio. Arrasta pra ver:";

function shareClientId() {
  try {
    let id = localStorage.getItem("riosemfio:client");
    if (!id) localStorage.setItem("riosemfio:client", (id = crypto.randomUUID()));
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

function trackShare(id) {
  try {
    const body = JSON.stringify({ client_id: shareClientId(), shares: { [id]: 1 } });
    navigator.sendBeacon("/api/events", new Blob([body], { type: "application/json" }));
  } catch {}
}

/** Wire the .share bar for one photo. Uses on* properties: calling it again for another photo replaces the handlers. */
function shareBar(el, id) {
  const url = `${location.origin}/f/${encodeURIComponent(id)}`;
  const native = el.querySelector('[data-share="native"]');
  const copy = el.querySelector('[data-share="copy"]');
  const wa = el.querySelector('[data-share="wa"]');
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
      copy.textContent = "Link copiado!";
      setTimeout(() => (copy.textContent = "Copiar link"), 2200);
    } catch {
      prompt("Copia o link:", url);
    }
    trackShare(id);
  };
  wa.href = `https://wa.me/?text=${encodeURIComponent(`${SHARE_TEXT} ${url}`)}`;
  wa.onclick = () => trackShare(id);
  copy.textContent = "Copiar link";
  copy.onclick = copyLink;
  native.hidden = !navigator.share; // no share sheet (most desktops): WhatsApp + copy are right there
  native.onclick = async () => {
    try {
      await navigator.share({ title: "Rio sem Fio", text: SHARE_TEXT, url });
      trackShare(id);
    } catch (e) {
      if (e?.name !== "AbortError") copyLink();
    }
  };
}

/** Give the frame the photo's own proportions (see .ba in style.css); 4:3 until it loads. */
function fitPhoto(ba) {
  const img = ba.querySelector(".before");
  const fit = () => img.naturalWidth && ba.style.setProperty("--r", img.naturalWidth / img.naturalHeight);
  if (img.complete) fit();
  img.addEventListener("load", fit, { once: true });
}

/** Minimal before/after for /f/:id: drag, tap to flip, Antes/Depois buttons, arrow keys. (The home page has its own, with likes.) */
function baSlider(fig) {
  const ba = fig.querySelector(".ba");
  const after = fig.querySelector(".after");
  fitPhoto(ba);
  after.decode().catch(() => {}); // "depois" starts clipped: decode it now so the first tap reveals a ready image
  const btns = fig.querySelectorAll(".seg button");
  let x = 100, start = null, dragging = false;
  const set = (v, anim) => {
    x = Math.max(0, Math.min(100, Math.round(v)));
    ba.classList.toggle("anim", !!anim);
    ba.style.setProperty("--x", x + "%");
    ba.setAttribute("aria-valuenow", x);
    ba.setAttribute("aria-valuetext", x === 100 ? "antes" : x === 0 ? "depois" : `${100 - x}% depois`);
    btns.forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.x) === x)));
  };
  set(100);
  btns.forEach((b) => b.addEventListener("click", () => set(Number(b.dataset.x), true)));
  ba.addEventListener("pointerdown", (e) => ((start = e.clientX), (dragging = false)));
  ba.addEventListener("pointermove", (e) => {
    if (start === null || (!dragging && Math.abs(e.clientX - start) < 6)) return;
    if (!dragging) (dragging = true), ba.setPointerCapture(e.pointerId), ba.classList.add("drag");
    set(((e.clientX - ba.getBoundingClientRect().left) / ba.clientWidth) * 100);
  });
  const end = (e) => {
    if (start !== null && !dragging && e.type === "pointerup") (x === 0 ? Promise.resolve() : after.decode().catch(() => {})).then(() => set(x === 0 ? 100 : 0, true));
    start = null;
    dragging = false;
    ba.classList.remove("drag");
  };
  ba.addEventListener("pointerup", end);
  ba.addEventListener("pointercancel", end);
  ba.addEventListener("keydown", (e) => {
    const k = { ArrowLeft: x - 5, ArrowDown: x - 5, ArrowRight: x + 5, ArrowUp: x + 5, Home: 0, End: 100 }[e.key];
    if (k !== undefined) set(k);
    else if (e.key === "Enter" || e.key === " ") set(x === 0 ? 100 : 0, true);
    else return;
    e.preventDefault();
  });
}
