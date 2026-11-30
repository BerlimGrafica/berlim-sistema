import { multiplicadorDoPrazo } from '@/lib/calculadoras/banner';

// Placas em PS (0,3, 1 ou 2 mm): a regra sem tela, para a tela nova de
// Calculadoras (/novascalculadoras).
//
// Um pedido costuma ter várias medidas, cada uma com a sua quantidade: a conta
// é do pedido inteiro.
//   preço do m²: o da placa no catálogo (pela espessura); laminada, +R$ 40/m²
//   pedido com 1 m² ou mais: área × preço do m²
//   abaixo de 1 m²: a média entre a área × preço e o "lado maior" × preço,
//     em que o lado maior é o do espaço que as placas ocupam juntas, encaixadas
//     do jeito mais compacto dentro de um metro (o encaixe abaixo). Uma placa
//     de 50 x 30 cm a R$ 100/m²: (0,15 × 100 + 0,5 × 100) ÷ 2 = R$ 32,50.
//     Se não couberem dentro de um metro, vale a área × preço.
//   sem valor mínimo
//   prazo: os mesmos acréscimos do banner (+30% outro dia, +60% no mesmo dia),
//     só sobre a produção
//   artes diferentes: quantidade × o valor de cada uma, digitados
//   extra: um valor à parte, digitado, com uma descrição opcional
//
// As medidas entram em CENTÍMETROS; a conta do m² converte aqui dentro.

// As três espessuras e como achar cada uma no catálogo (pelo nome: "PS" e a
// espessura, em qualquer grafia de "0,3 mm", "0.3mm"…).
export const ESPESSURAS = [
    { valor: '0.3', rotulo: '0,3 mm', texto: 'PS 0,3mm', busca: /(^|[^\d])0[,.]3\s*MM/ },
    { valor: '1', rotulo: '1 mm', texto: 'PS 1mm', busca: /(^|[^\d,.])1\s*MM/ },
    { valor: '2', rotulo: '2 mm', texto: 'PS 2mm', busca: /(^|[^\d,.])2\s*MM/ },
];
export const LAMINACAO_M2 = 40;
// O metro onde as placas pequenas são encaixadas, em cm.
export const METRO_CM = 100;
// Acima disto o encaixe não é feito (um pedido assim já passa de 1 m²).
const MAX_PECAS_ENCAIXE = 2000;

const semAcento = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

// O preço do m² de cada espessura, do catálogo: o produto com "PS" e a
// espessura no nome (com "PLACA" no nome, se houver mais de um). `produtos`
// vem do banco com preco_base em centavos. Sem produto, a espessura fica sem
// preço e a tela avisa.
export function precosDoCatalogo(produtos = []) {
    const saida = {};
    for (const e of ESPESSURAS) {
        const achados = produtos.filter(p => { const n = semAcento(p.nome); return /(^|[^A-Z])PS([^A-Z]|$)/.test(n) && e.busca.test(n); });
        const p = achados.find(x => semAcento(x.nome).includes('PLACA')) || achados[0];
        saida[e.valor] = p ? { id: p.id, nome: p.nome, preco: (Number(p.preco_base) || 0) / 100 } : null;
    }
    return saida;
}

// O encaixe: as placas (em cm) juntas, do jeito mais compacto, dentro de um
// metro. Em prateleiras, como se corta: cada linha tem a altura da placa mais
// alta dela, e cada placa entra na primeira linha onde couber. Tenta cada
// largura de 1 em 1 cm e as placas deitadas ou em pé, e fica com o encaixe de
// menor "lado maior". Devolve { lado, w, h, pos: [{ x, y, w, h }] } ou null
// quando as placas não cabem num metro.
export function encaixar(medidas, limite = METRO_CM) {
    const pecas = [];
    for (const m of medidas) for (let i = 0; i < m.q; i++) pecas.push([m.l, m.a]);
    if (!pecas.length || pecas.length > MAX_PECAS_ENCAIXE) return null;
    if (pecas.some(([l, a]) => Math.min(l, a) > limite)) return null;
    const menorLargura = Math.ceil(Math.max(...pecas.map(([l, a]) => Math.min(l, a))) - 1e-9);
    let melhor = null;
    for (const deitadas of [true, false]) {
        for (let W = menorLargura; W <= limite; W++) {
            const rs = [];
            for (const [l, a] of pecas) {
                const maior = Math.max(l, a), menor = Math.min(l, a);
                let w = deitadas ? maior : menor, h = deitadas ? menor : maior;
                if (w > W + 1e-9) [w, h] = [h, w];
                if (w > W + 1e-9) { rs.length = 0; break; }
                rs.push({ w, h });
            }
            if (!rs.length) continue;
            rs.sort((x, y) => y.h - x.h || y.w - x.w);
            const prateleiras = [], pos = [];
            let H = 0, usada = 0;
            for (const r of rs) {
                let p = prateleiras.find(s => s.usado + r.w <= W + 1e-9);
                if (!p) { p = { y: H, usado: 0 }; prateleiras.push(p); H += r.h; }
                pos.push({ x: p.usado, y: p.y, w: r.w, h: r.h });
                p.usado += r.w; usada = Math.max(usada, p.usado);
            }
            if (H > limite + 1e-9) continue;
            const lado = Math.max(usada, H);
            if (!melhor || lado < melhor.lado - 1e-9 || (Math.abs(lado - melhor.lado) < 1e-9 && usada * H < melhor.w * melhor.h)) melhor = { lado, w: usada, h: H, pos };
        }
    }
    return melhor;
}

export const CONFIG_PADRAO = { espessura: '1', laminado: false, artes: '', valorArte: '', extra: '', extraDescricao: '', prazo: 'padrao' };
// As medidas são uma lista: a tela começa com uma linha vazia.
export const novaMedida = () => ({ largura: '', altura: '', quantidade: '1' });

const medida = v => parseFloat(String(v ?? '').replace(',', '.'));
// Dinheiro digitado: "12,50", "1.234,56" ou "12.5".
const dinheiro = v => {
    const s = String(v ?? '').trim();
    if (!s) return 0;
    const n = parseFloat(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
    return Number.isFinite(n) && n > 0 ? n : 0;
};
const reais = v => v.toFixed(2).replace('.', ',');
const medidaNoTexto = n => String(Number(n.toPrecision(12))).replace('.', ',');

export function calcularPlacas(entrada, precos) {
    const c = { ...CONFIG_PADRAO, medidas: [novaMedida()], ...entrada };
    const esp = ESPESSURAS.find(e => e.valor === c.espessura) || ESPESSURAS[1];
    const catalogo = precos?.[esp.valor] || null;
    const medidas = (c.medidas || [])
        .map(m => ({ l: medida(m.largura), a: medida(m.altura), q: parseInt(m.quantidade, 10) || 0 }))
        .filter(m => m.l > 0 && m.a > 0 && m.q > 0);
    const quantidade = medidas.reduce((s, m) => s + m.q, 0);
    const area = medidas.reduce((s, m) => s + m.l * m.a * m.q, 0) / 10000;
    const multiplicador = multiplicadorDoPrazo(c.prazo);
    const artes = parseInt(c.artes, 10) || 0, valorArte = dinheiro(c.valorArte), extra = dinheiro(c.extra);
    const base = { ok: false, total: 0, medidas, quantidade, area, multiplicador, espessura: esp, catalogo, artes, valorArte, extra };
    if (!medidas.length) return base;
    if (!catalogo) return { ...base, motivo: `Não achei a placa de ${esp.rotulo} no catálogo de produtos.` };

    // A tela manda o sim/não como texto ('true'/'false').
    const laminado = c.laminado === true || c.laminado === 'true';
    const valorM2 = catalogo.preco + (laminado ? LAMINACAO_M2 : 0);
    // Abaixo de 1 m², a média com o lado maior do encaixe.
    const encaixe = area < 1 ? encaixar(medidas) : null;
    let producao, regra, pelaArea = area * valorM2, peloLado = 0;
    if (encaixe) {
        peloLado = encaixe.lado / 100 * valorM2;
        producao = (pelaArea + peloLado) / 2; regra = 'media';
    } else { producao = pelaArea; regra = 'area'; }
    producao *= multiplicador;
    const custoArtes = artes * valorArte;
    const total = Number((producao + custoArtes + extra).toFixed(2));

    const listaMedidas = medidas.length === 1
        ? `${medidaNoTexto(medidas[0].l)}x${medidaNoTexto(medidas[0].a)}cm`
        : medidas.map(m => `${m.q}x ${medidaNoTexto(m.l)}x${medidaNoTexto(m.a)}cm`).join(' + ');
    // "Placa Adesivada | 60x80cm | PS 1mm | Adesivada em Vinil | Impressão Látex |
    // Sem Laminação - R$ …", sempre com a quantidade na frente ("1 Placa Adesivada").
    const texto = `${quantidade} ${quantidade > 1 ? 'Placas Adesivadas' : 'Placa Adesivada'} | ${listaMedidas} | ${esp.texto} | Adesivada em Vinil | Impressão Látex | ${laminado ? 'Laminado Brilho ou Fosco' : 'Sem Laminação'}`
        + (artes > 0 ? ` | ${artes} ${artes > 1 ? 'artes diferentes' : 'arte'}` : '')
        + (extra > 0 ? ` | ${String(c.extraDescricao || '').trim() || 'Adicional'}` : '')
        + ` - R$ ${reais(total)}`;

    return {
        ...base, ok: true, valorM2, laminado, regra, encaixe, pelaArea, peloLado,
        producao: Number(producao.toFixed(2)), custoArtes, total, unitario: total / quantidade, texto,
    };
}
