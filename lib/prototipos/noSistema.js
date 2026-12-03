// As telas novas (public/prototipos/*.html) foram desenhadas para abrir sozinhas,
// com uma barra no topo que faz o papel do cabeçalho do sistema: o nome da
// tela, uma nota e um botão de tema próprio. Dentro do sistema essa barra
// sobra — o cabeçalho de verdade já está em cima — e o tema tem de ser o do
// sistema, o botão ao lado do sino.
//
// Esta função prepara o HTML de qualquer tela nova para rodar dentro do
// sistema, num lugar só, em vez de cada protótipo resolver do seu jeito:
//   - esconde a barra (.proto) e zera a altura que ela ocupava
//     (--altura-cabecalho), de onde as gavetas e as faixas presas se medem;
//   - segue o tema da página do sistema: começa com ele e acompanha cada troca.
//     O iframe é da mesma origem, então lê a classe `dark` do <html> lá de fora
//     (a mesma que o botão do sistema liga, em hooks/useAuth.js) e observa
//     quando ela muda. Depois de trocar, redesenha a tela, para o que é
//     calculado com as cores do tema (gráficos) acompanhar;
//   - desenha as dicas (o `title` de cada elemento) no padrão do sistema, a
//     mesma caixa escura dos gráficos da Vendas e do Início, em vez do quadro
//     nativo do navegador. As telas continuam escrevendo só `title`.
//
// Aberto sozinho (fora do sistema), o protótipo continua com a barra, o botão
// de tema e as dicas nativas.
const CSS = `<style id="no-sistema">
.proto { display: none !important; }
html { --altura-cabecalho: 0px !important; }
/* a dica do sistema: a mesma .tip dos gráficos (DESIGN.md › Popover e toast) */
.dica-sis { position: fixed; z-index: 2147483000; pointer-events: none; max-width: 300px; padding: 6px 9px; border-radius: 7px;
  background: var(--tinta, #111827); color: var(--superficie, #fff); box-shadow: 0 12px 28px -8px rgba(15,23,42,.24), 0 1px 3px rgba(15,23,42,.08);
  font: 500 12px/1.45 Montserrat, system-ui, sans-serif; white-space: pre-line; overflow-wrap: anywhere; animation: dicaSisEntra .12s ease-out; }
.dark .dica-sis { box-shadow: 0 12px 28px -8px rgba(0,0,0,.6); }
.dica-sis[hidden] { display: none; }
@keyframes dicaSisEntra { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .dica-sis { animation: none; } }
</style>`;

const TEMA = `<script>(() => {
  let fora;
  try { fora = window.parent !== window ? window.parent.document.documentElement : null; } catch (e) { fora = null; }
  if (!fora) return;
  const raiz = document.documentElement;
  const aplicar = (redesenhar) => {
    const escuro = fora.classList.contains('dark');
    if (raiz.classList.contains('dark') === escuro) return;
    raiz.classList.toggle('dark', escuro);
    if (redesenhar && typeof render === 'function') { try { render(); } catch (e) {} }
  };
  aplicar(false);
  new MutationObserver(() => aplicar(true)).observe(fora, { attributes: true, attributeFilter: ['class'] });
})();</script>`;

// A dica: ao parar o mouse num elemento com title (ou chegar nele pelo
// teclado), o texto sai do title — para o quadro nativo não aparecer junto —
// e volta quando o mouse sai. Aparece acima do elemento (abaixo, se não couber),
// depois de um instante; passando de um elemento a outro logo em seguida, já
// aparece. Some ao clicar, rolar ou digitar.
const DICA = `<script>(() => {
  const caixa = document.createElement('div'); caixa.className = 'dica-sis'; caixa.hidden = true; caixa.setAttribute('role', 'tooltip');
  let alvo = null, timer = 0, ultimaVez = 0;
  const pegar = el => {
    const t = el.getAttribute('title'); if (t === null) return;
    el.dataset.dicaSis = t; el.removeAttribute('title');
    if (!el.hasAttribute('aria-label') && !el.textContent.trim()) el.setAttribute('aria-label', t);
  };
  const devolver = el => {
    if (!el || el.dataset.dicaSis === undefined) return;
    if (!el.hasAttribute('title')) el.setAttribute('title', el.dataset.dicaSis);
    delete el.dataset.dicaSis;
  };
  const esconder = () => { clearTimeout(timer); if (!caixa.hidden) ultimaVez = Date.now(); caixa.hidden = true; devolver(alvo); alvo = null; };
  const posicionar = () => {
    if (!alvo || !alvo.isConnected) return esconder();
    const txt = (alvo.dataset.dicaSis || '').trim(); if (!txt) return esconder();
    if (!caixa.isConnected) document.body.appendChild(caixa);
    caixa.textContent = txt.length > 600 ? txt.slice(0, 600) + '…' : txt;
    caixa.hidden = false;
    const r = alvo.getBoundingClientRect(), w = caixa.offsetWidth, h = caixa.offsetHeight;
    let top = r.top - h - 6; if (top < 6) top = r.bottom + 6;
    caixa.style.left = Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2)) + 'px';
    caixa.style.top = Math.max(6, Math.min(innerHeight - h - 6, top)) + 'px';
  };
  const mostrar = (el, logo) => {
    if (el === alvo) return;
    esconder(); alvo = el; pegar(el);
    timer = setTimeout(posicionar, logo || Date.now() - ultimaVez < 400 ? 0 : 350);
  };
  document.addEventListener('pointerover', e => {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    const el = e.target.closest && e.target.closest('[title], [data-dica-sis]');
    if (el) mostrar(el); else if (alvo) esconder();
  });
  document.addEventListener('pointerout', e => {
    if (!alvo) return;
    const para = e.relatedTarget;
    if (para && alvo.contains(para)) return;
    esconder();
  });
  // Uma tela que troca o title enquanto o mouse está em cima: pega o novo.
  document.addEventListener('pointermove', () => {
    if (alvo && alvo.hasAttribute('title')) { pegar(alvo); if (!caixa.hidden) posicionar(); }
  }, { passive: true });
  document.addEventListener('focusin', e => {
    const el = e.target.closest && e.target.closest('[title], [data-dica-sis]');
    if (el && el.matches(':focus-visible')) mostrar(el, true); else if (alvo) esconder();
  });
  document.addEventListener('focusout', e => { if (alvo && e.target === alvo) esconder(); });
  ['pointerdown', 'keydown', 'wheel'].forEach(t => document.addEventListener(t, esconder, true));
  addEventListener('scroll', esconder, { capture: true, passive: true });
  addEventListener('blur', esconder);
})();</script>`;

export function prepararNoSistema(html) {
    if (!html) return html;
    const scripts = TEMA + DICA;
    const fimBody = html.lastIndexOf('</body>');
    const comScript = fimBody >= 0 ? html.slice(0, fimBody) + scripts + html.slice(fimBody) : html + scripts;
    return comScript.replace('</head>', `${CSS}</head>`);
}
