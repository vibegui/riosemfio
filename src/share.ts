// /f/:id: the public page a person shares after their photo is ready. Server-rendered so link previews read the OG tags.

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const TITLE = "Imagina essa rua sem fio";

const head = (title: string, extra = "") => `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0a3b2c">
<title>${esc(title)}</title>
${extra}
<link rel="icon" type="image/svg+xml" href="/icon.svg">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Unbounded:wght@600;900&family=DM+Sans:wght@400;600;800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<header class="top"><a href="/" class="brand" aria-label="Rio sem Fio"><img src="/logo.svg" alt="Rio sem Fio" width="100" height="52"></a></header>`;

const SHARE_BAR = `<div class="share">
  <button type="button" class="pill lime" data-share="native">Compartilhar</button>
  <a class="pill wa" data-share="wa" target="_blank" rel="noopener">WhatsApp</a>
  <button type="button" class="pill ghost" data-share="copy">Copiar link</button>
</div>`;

export function sharePage(p: { id: string; caption: string | null; credit: string | null; credit_url: string | null }, origin: string) {
  const id = encodeURIComponent(p.id);
  const url = `${origin}/f/${id}`;
  const caption = p.caption?.trim().replace(/[.\s]+$/, "") || "Uma rua do Rio"; // captions often end in "." already
  const desc = `${caption}. Arrasta pra ver o fio sumir e manda a foto da sua rua também.`;
  const meta = `<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Rio sem Fio">
<meta property="og:title" content="${TITLE}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${origin}/img/s/${id}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Antes e depois: a mesma rua do Rio, com e sem fios">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${TITLE}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${origin}/img/s/${id}">`;
  const credit = p.credit
    ? p.credit_url
      ? `<a class="credit" href="${esc(p.credit_url)}" target="_blank" rel="noopener">${esc(p.credit)}</a>`
      : `<span class="credit">${esc(p.credit)}</span>`
    : "";
  return `${head(`${TITLE} · Rio sem Fio`, meta)}
<main class="fpage">
  <h1>${TITLE}</h1>
  <p class="sub">Arrasta pra ver o fio sumir.</p>
  <figure class="card">
    <div class="ba" tabindex="0" role="slider" aria-label="Comparar antes e depois" aria-valuemin="0" aria-valuemax="100">
      <img class="before" src="/img/o/${id}" alt="Antes: foto original com fios">
      <img class="after" src="/img/g/${id}" alt="Depois: a mesma foto sem fios">
      <span class="bar"></span><span class="knob" aria-hidden="true"></span>
      <span class="lbl l1">antes</span><span class="lbl l2">depois</span>
    </div>
    <div class="seg" role="group" aria-label="Ver foto">
      <button type="button" data-x="100">Antes</button><button type="button" data-x="0">Depois</button>
    </div>
    <figcaption><span class="cap">${esc(caption)}</span></figcaption>
    ${credit}
  </figure>
  ${SHARE_BAR}
  <section class="fcta">
    <h2>E a sua rua?</h2>
    <p>Manda uma foto de uma rua do Rio com fio e veja como ela fica sem.</p>
    <a class="pill lime" href="/?utm_source=share&amp;utm_medium=f#up">Manda a foto da sua rua</a>
  </section>
</main>
<footer class="foot"><p>imagens geradas por IA: são ilustração, não projeto.</p></footer>
<script src="/share.js"></script>
<script>baSlider(document.querySelector(".card"));shareBar(document.querySelector(".share"),${JSON.stringify(p.id).replace(/</g, "\\u003c")});</script>
</body>
</html>`;
}

export const missingPage = () => `${head("Rio sem Fio", '<meta name="robots" content="noindex">')}
<main class="fpage">
  <h1>Essa foto não está aqui</h1>
  <p class="sub">Ela pode ainda estar ficando pronta. Enquanto isso, manda a foto da sua rua.</p>
  <a class="pill lime" href="/#up">Manda a foto da sua rua</a>
</main>
</body>
</html>`;
