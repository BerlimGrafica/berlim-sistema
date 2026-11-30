"use client";
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSessao } from '@/context/SessaoContext';
import { useFinanceiro } from '@/context/FinanceiroContext';
import { useCadastros } from '@/context/CadastrosContext';
import { useNotasFiscais } from '@/context/NotasFiscaisContext';
import { usePedidos } from '@/context/PedidosContext';
import { useContaDoPrototipo } from '@/hooks/useContaDoPrototipo';
import { useAbrirOSDoPrototipo } from '@/hooks/useAbrirOSDoPrototipo';
import { buscarContasReceber } from '@/lib/financeiro/receber';
import { buscarBoletos } from '@/lib/financeiro/boletos';
import { buscarNotasConcluidas, procurarNotasConcluidas, buscarNotaPorId } from '@/lib/financeiro/notas';
import { ouvirPedidosMudados } from '@/lib/pedidos/mudancas';
import { CATEGORIAS_CONTA } from '@/lib/utils/constants';
import { formatarMoeda, mascararCliente, obterDataAtual } from '@/lib/utils/formatters';
import LogoCarregando from '@/components/ui/LogoCarregando';
import { prepararNoSistema } from '@/lib/prototipos/noSistema';

// Protótipo da nova tela do Financeiro, no padrão do DESIGN.md: as cinco partes
// numa tela só, com abas. Contas a pagar é o protótipo de /novascontas.
//
// Como nos outros protótipos, public/prototipos/financeiro.html é só a casca.
// - Contas a pagar, Faturamento e Notas fiscais já estão na memória: entram
//   junto do HTML, no lugar do marcador /*FINANCEIRO*/, sem consulta nova.
// - Contas a receber e Boletos o protótipo PEDE por mensagem quando a aba abre:
//   a vista contas_receber (uma linha por O.S. que deve, somada no banco) e os
//   boletos lidos pelo lado do pagamento (lib/financeiro/). Nada é lido sem a
//   aba aberta, e nada em laço. Depois, o tempo real diz quais O.S. mudaram
//   (lib/pedidos/mudancas.js) e o protótipo relê só essas, no mesmo período.
// Quase nada grava aqui: "Abrir O.S." abre a O.S. real por cima
// (useAbrirOSDoPrototipo); conta, nota e empresa abrem os modais de hoje, que
// gravam. A exceção são os dados do boleto (CNPJ, número, valor, emissão,
// vencimento, protesto) e o "pago": gravam de verdade, pelas MESMAS funções da
// tela de Boletos de hoje (atualizarCampoInline / atualizarPagamentoBoleto), com
// as mesmas permissões — não há modal para levar esse preenchimento.
// created_at é um instante em UTC; a data que importa é a do dia em Brasília.
const dataLocalDe = ts => {
    if (!ts) return '';
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const ehData = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const CATEGORIAS_VALIDAS = new Set(CATEGORIAS_CONTA.map(c => c.value));
const SITUACOES_EMPRESA = new Set(['Em Análise', 'Aprovado', 'Reprovado']);

// Os campos do boleto que moram na O.S. e o tipo de valor que cada um aceita.
// Só estes passam: a mensagem vem do iframe e não escolhe coluna à vontade.
const CAMPOS_BOLETO = {
    boleto_cnpj: v => typeof v === 'string' && v.length <= 20,
    boleto_numero: v => typeof v === 'string' && v.length <= 60,
    boleto_data_emissao: v => v === '' || ehData(v),
    prazo_pagamento: v => v === '' || ehData(v),
    boleto_protesto_negativacao: v => typeof v === 'boolean',
};

// Uma nota no formato do protótipo (no modo demonstração, sem dado pessoal).
const notaParaProto = (n, isDemo) => ({
    id: n.id, cliente: mascararCliente(n.cliente || '', isDemo), razao: isDemo ? '' : (n.razao_social || ''), cnpj: isDemo ? '' : (n.cnpj || ''),
    contato: isDemo ? '' : (n.contato || ''), envio: n.forma_envio || '', tipo: n.tipo_nota || '', servico: n.servico_feito || '',
    valor: n.valor_pago || 0, obs: n.observacoes || '', obsCliente: n.observacao_cliente || '', pagamento: n.forma_pagamento || '',
    transporte: n.forma_transporte || '', endereco: isDemo ? '' : (n.endereco || ''), criado: dataLocalDe(n.created_at), concluida: !!n.concluido,
});

// somente="notas": a tela solta de Notas fiscais (/notas-fiscais) usa esta mesma
// tela só com a aba de notas, sem mandar contas, fornecedores e empresas.
export default function Page({ somente } = {}) {
    const { isDemo, usuario } = useSessao();
    // Quem conclui nota e gera uma nova a partir de outra: as mesmas pessoas da tela de hoje.
    const podeNotas = usuario?.nivel === 'Administrador' || usuario?.nivel === 'Financeiro';
    const { contasPagar, empresasFaturamento, dadosCarregados, setNovaEmpresaFaturamento, setModalEmpresaFaturamentoAberto, atualizarPagamentoBoleto, concluirBoletoContasReceber,
        gravarConta, pagarConta, mudarSituacaoEmpresa } = useFinanceiro();
    const { atualizarCampoInline } = usePedidos();
    const { fornecedores } = useCadastros();
    const { notasFiscais, setNotaFiscalEmEdicao, setModalNotaFiscalAberto, reabrirNotaFiscal, marcarNotaConcluida, duplicarNotaFiscal, excluirNotaFiscal, gravarNotaFiscal } = useNotasFiscais();
    const [modelo, setModelo] = useState(null);
    const { iframeRef, modalOS } = useAbrirOSDoPrototipo();
    useContaDoPrototipo(iframeRef);

    useEffect(() => {
        let vivo = true;
        fetch('/prototipos/financeiro.html').then(r => r.text()).then(t => { if (vivo) setModelo(t); });
        return () => { vivo = false; };
    }, []);

    const dados = useMemo(
        () => montarDados({ contasPagar, fornecedores, empresasFaturamento, notasFiscais, isDemo, podeNotas, somente }),
        [contasPagar, fornecedores, empresasFaturamento, notasFiscais, isDemo, podeNotas, somente],
    );
    // A casca é montada uma vez, quando o modelo e a memória estão prontos.
    // Depois, contas, empresas e notas novas vão por mensagem ('dados'):
    // recarregar o iframe a cada conta salva fecharia a gaveta e a aba aberta.
    const html = useMemo(() => {
        if (!modelo || !dadosCarregados) return null;
        // "<" escapado para um nome nunca fechar o <script> do protótipo.
        const json = JSON.stringify(dados).replace(/</g, '\\u003c');
        return prepararNoSistema(modelo.replace('/*FINANCEIRO*/', `const DADOS = ${json};`));
    }, [modelo, dadosCarregados]); // eslint-disable-line react-hooks/exhaustive-deps
    const dadosRef = useRef(dados);
    const enviarDados = useMemo(() => () => {
        const d = dadosRef.current;
        iframeRef.current?.contentWindow?.postMessage({ tipo: 'dados', contas: d.contas, empresas: d.empresas, notas: d.notas }, '/');
    }, [iframeRef]);
    useEffect(() => {
        dadosRef.current = dados;
        if (html) enviarDados();
    }, [html, dados, enviarDados]);

    // O protótipo pede contas a receber e boletos quando a aba abre; a página lê
    // e responde. E pede os modais de hoje para editar uma nota ou uma empresa.
    useEffect(() => {
        async function aoReceber(e) {
            const quadro = iframeRef.current;
            if (!quadro || e.source !== quadro.contentWindow) return;
            const msg = e.data || {};
            const responder = r => quadro.contentWindow?.postMessage(r, '/');
            // O período vem do protótipo: só passa adiante data de verdade.
            const periodo = { de: ehData(msg.de) ? msg.de : '', ate: ehData(msg.ate) ? msg.ate : '' };
            // Releitura do tempo real: só as O.S. que mudaram (números, e poucas).
            const ids = Array.isArray(msg.ids) ? msg.ids.filter(Number.isInteger).slice(0, 100) : null;
            if (ids && !ids.length) return;
            if (msg.tipo === 'pedir-receber') {
                const r = await buscarContasReceber(periodo, ids);
                if (r.erro) return responder({ tipo: 'receber-erro', pedido: msg.pedido, ids, erro: r.erro.message || 'Não deu para carregar as contas a receber.' });
                responder({
                    tipo: 'receber', pedido: msg.pedido, ids, total: r.total, antes: r.antes,
                    lista: r.lista.map(o => ({
                        id: o.id, cliente: mascararCliente(o.cliente || '', isDemo), clienteId: o.cliente_id || null, status: o.status,
                        pedido: o.data_pedido || '', prazo: o.prazo || '', retirada: o.data_retirada || '', vence: o.boleto_vence || '',
                        total: o.total || 0, recebido: o.recebido || 0, boleto: o.em_boleto || 0, saldo: o.saldo || 0,
                        ultimo: o.ultimo_pagamento || '', formas: o.formas || [], nItens: o.n_itens || 0, itens: o.itens || '',
                    })),
                });
            }
            if (msg.tipo === 'pedir-boletos') {
                const r = await buscarBoletos(periodo, ids);
                if (r.erro) return responder({ tipo: 'boletos-erro', pedido: msg.pedido, ids, erro: r.erro.message || 'Não deu para carregar os boletos.' });
                responder({ tipo: 'boletos', pedido: msg.pedido, ids, vencidosAntes: r.vencidosAntes, lista: r.lista.map(b => ({ ...b, cliente: mascararCliente(b.cliente, isDemo), cnpj: isDemo ? '' : b.cnpj })) });
            }
            // Preencher o boleto: grava pelas funções da tela de Boletos de hoje.
            if (msg.tipo === 'salvar-boleto' && Number.isInteger(msg.os)) {
                if (msg.campo === 'valor' && Number.isInteger(msg.centavos) && msg.centavos >= 0) {
                    return atualizarPagamentoBoleto({ id: msg.os }, { valor: formatarMoeda(String(msg.centavos)) });
                }
                const valido = CAMPOS_BOLETO[msg.campo];
                if (valido && valido(msg.valor)) return atualizarCampoInline(msg.os, msg.campo, msg.valor === '' ? null : msg.valor);
                return;
            }
            if (msg.tipo === 'concluir-boleto' && Number.isInteger(msg.os)) return concluirBoletoContasReceber({ id: msg.os });
            if (msg.tipo === 'pedir-notas') {
                const r = await buscarNotasConcluidas(periodo);
                if (r.erro) return responder({ tipo: 'notas-erro', pedido: msg.pedido, erro: r.erro.message || 'Não deu para carregar as notas.' });
                responder({ tipo: 'notas', pedido: msg.pedido, total: r.total, lista: r.lista.map(n => notaParaProto(n, isDemo)) });
            }
            // A busca nas concluídas de todos os tempos (um cliente antigo).
            if (msg.tipo === 'procurar-notas' && typeof msg.q === 'string') {
                const r = await procurarNotasConcluidas(msg.q);
                if (r.erro) return responder({ tipo: 'notas-achadas', pedido: msg.pedido, erro: r.erro.message || 'Não deu para procurar as notas.' });
                return responder({ tipo: 'notas-achadas', pedido: msg.pedido, lista: r.lista.map(n => notaParaProto(n, isDemo)) });
            }
            // O clique veio de dentro do iframe: tirar o foco de lá devolve o
            // teclado (Esc, Tab) para a página, onde o modal abre.
            if (msg.tipo === 'editar-nota' && Number.isInteger(msg.id)) {
                const n = notasFiscais.find(x => x.id === msg.id);
                if (!n) return;
                quadro.blur();
                setNotaFiscalEmEdicao({ ...n, valor_pago: n.valor_pago ? formatarMoeda(Math.round(n.valor_pago).toString()) : '' });
                setModalNotaFiscalAberto(true);
            }
            // "Gerar nova nota" a partir de uma concluída: a função da tela de hoje
            // (dados da empresa; serviço, valor e tipo em branco), já confirmada no
            // botão do protótipo. A nota nova abre no modal para preencher o resto.
            if (msg.tipo === 'gerar-nota' && Number.isInteger(msg.id) && podeNotas && !isDemo) {
                // A memória tem só as 1.000 notas mais recentes: uma antiga vem do banco.
                const n = notasFiscais.find(x => x.id === msg.id) || (await buscarNotaPorId(msg.id)).nota;
                if (!n?.concluido) return;
                const nova = await reabrirNotaFiscal(n, { jaConfirmado: true });
                if (!nova) return;
                // A nota nova abre no modal novo, lá dentro, para preencher o resto.
                return responder({ tipo: 'abrir-nota', nota: notaParaProto(nova, isDemo) });
            }
            if (msg.tipo === 'editar-empresa' && Number.isInteger(msg.id)) {
                const emp = empresasFaturamento.find(x => x.id === msg.id);
                if (!emp) return;
                quadro.blur();
                setNovaEmpresaFaturamento(emp);
                setModalEmpresaFaturamentoAberto(true);
            }
            if (msg.tipo === 'nova-empresa') {
                quadro.blur();
                setNovaEmpresaFaturamento({ id: null, nome: '', cnpj: '', status: 'Aprovado' });
                setModalEmpresaFaturamentoAberto(true);
            }
            if (msg.tipo === 'pronto') return enviarDados();
            // Do menu do botão direito numa nota: duplicar e excluir pelas funções
            // da tela de hoje. Excluir pergunta antes, com a confirmação do sistema;
            // o foco sai do iframe para o teclado chegar nela.
            if (msg.tipo === 'duplicar-nota' && Number.isInteger(msg.id) && !isDemo) {
                const n = notasFiscais.find(x => x.id === msg.id);
                if (n) duplicarNotaFiscal(n);
                return;
            }
            if (msg.tipo === 'excluir-nota' && Number.isInteger(msg.id) && podeNotas && !isDemo) {
                if (!notasFiscais.some(x => x.id === msg.id)) return;
                quadro.blur();
                excluirNotaFiscal(msg.id);
                return;
            }

            // O que se grava daqui: o pedido vem com um número (`n`) e a resposta
            // volta com ele. Mesmos miolos do modal de hoje, mesmas permissões.
            if (!Number.isInteger(msg.n)) return;
            const devolver = r => responder({ n: msg.n, ok: !r.erro, erro: r.erro || null, id: r.conta?.id ?? null });
            if (msg.tipo === 'pagar-conta') {
                if (!contasPagar.some(c => c.id === msg.id)) return devolver({ erro: 'Conta não encontrada.' });
                return devolver(await pagarConta(msg.id));
            }
            if (msg.tipo === 'salvar-conta') {
                const c = msg.conta || {};
                const existente = Number.isInteger(msg.id) ? contasPagar.find(x => x.id === msg.id) : null;
                if (msg.id != null && !existente) return devolver({ erro: 'Conta não encontrada.' });
                const categoria = CATEGORIAS_VALIDAS.has(c.categoria) ? c.categoria : 'Despesa';
                const fornecedorId = categoria !== 'Despesa' && Number.isInteger(c.fornecedor_id) && fornecedores.some(f => f.id === c.fornecedor_id) ? c.fornecedor_id : null;
                const descricao = typeof c.descricao === 'string' ? c.descricao.trim().slice(0, 200) : '';
                if (!descricao || !Number.isInteger(c.valor) || c.valor <= 0 || !ehData(c.vencimento)) return devolver({ erro: 'Preencha descrição, valor e vencimento.' });
                const parcelas = c.recorrente && Number.isInteger(c.recorrente_total_parcelas) && c.recorrente_total_parcelas >= 2 ? Math.min(c.recorrente_total_parcelas, 120) : null;
                const contaFormatada = {
                    descricao, valor: c.valor, vencimento: c.vencimento, status: c.status === 'Pago' ? 'Pago' : 'Pendente',
                    recorrente: !!c.recorrente, recorrente_total_parcelas: c.recorrente ? parcelas : null,
                    categoria, fornecedor_id: fornecedorId,
                    // A parcela de uma conta que já existe fica como está; a nova começa na 1.
                    ...(existente ? {} : { recorrente_parcela_atual: 1 }),
                };
                return devolver(await gravarConta(existente?.id ?? null, contaFormatada));
            }
            if (msg.tipo === 'situacao-empresa') {
                if (!empresasFaturamento.some(x => x.id === msg.id) || !SITUACOES_EMPRESA.has(msg.status)) return devolver({ erro: 'Empresa ou situação inválida.' });
                return devolver(await mudarSituacaoEmpresa(msg.id, msg.status));
            }
            // O modal novo de nota: o preenchimento interno, pelo mesmo miolo do modal de hoje.
            if (msg.tipo === 'salvar-nota') {
                if (isDemo) return devolver({ erro: 'A conta de demonstração não altera notas.' });
                if (!notasFiscais.some(x => x.id === msg.id)) return devolver({ erro: 'Nota não encontrada.' });
                const c = msg.campos || {};
                const texto = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
                const tipo = c.tipo_nota === 'DANFE' || c.tipo_nota === 'Serviço' ? c.tipo_nota : null;
                return devolver(await gravarNotaFiscal(msg.id, {
                    cliente: texto(c.cliente, 200).trim(), tipo_nota: tipo, servico_feito: texto(c.servico_feito, 500).trim(),
                    valor_pago: Number.isInteger(c.valor_pago) && c.valor_pago > 0 ? c.valor_pago : null,
                    observacoes: texto(c.observacoes, 2000),
                    forma_pagamento: texto(c.forma_pagamento, 100).trim() || null, forma_transporte: texto(c.forma_transporte, 100).trim() || null,
                }));
            }
            if (msg.tipo === 'concluir-nota') {
                if (!podeNotas || isDemo) return devolver({ erro: 'Só Administrador e Financeiro concluem notas.' });
                if (!notasFiscais.some(x => x.id === msg.id)) return devolver({ erro: 'Nota não encontrada.' });
                return devolver(await marcarNotaConcluida(msg.id));
            }
        }
        window.addEventListener('message', aoReceber);
        return () => window.removeEventListener('message', aoReceber);
    }, [iframeRef, enviarDados, contasPagar, fornecedores, gravarConta, pagarConta, mudarSituacaoEmpresa, marcarNotaConcluida, duplicarNotaFiscal, excluirNotaFiscal, gravarNotaFiscal, isDemo, podeNotas, reabrirNotaFiscal, notasFiscais, empresasFaturamento, setNotaFiscalEmEdicao, setModalNotaFiscalAberto, setNovaEmpresaFaturamento, setModalEmpresaFaturamentoAberto, atualizarPagamentoBoleto, concluirBoletoContasReceber, atualizarCampoInline]);

    // O tempo real diz quais O.S. mudaram; o protótipo relê só essas nas abas
    // que vieram do banco. É isto que dispensa um botão de atualizar.
    useEffect(() => ouvirPedidosMudados(({ ids, tudo }) => {
        iframeRef.current?.contentWindow?.postMessage({ tipo: 'pedidos-mudaram', ids, tudo }, '/');
    }), [iframeRef]);

    if (!html) {
        return <div className="min-h-[60vh] grid place-items-center"><LogoCarregando mostrarTexto texto="Carregando protótipo" /></div>;
    }

    return (
        <>
            <iframe
                ref={iframeRef}
                title="Protótipo da nova tela do Financeiro"
                srcDoc={html}
                className="absolute inset-0 w-full h-full border-0"
            />
            {modalOS}
        </>
    );
}

// O que vai para o protótipo: contas, empresas e notas pendentes (já estão na
// memória) e os cadastros que o modal de conta usa.
function montarDados({ contasPagar, fornecedores, empresasFaturamento, notasFiscais, isDemo, podeNotas, somente }) {
    // Só as notas: o resto nem entra no protótipo.
    if (somente === 'notas') { contasPagar = []; fornecedores = []; empresasFaturamento = []; }
    return {
        hoje: obterDataAtual(),
        somente: somente || null,
        contas: contasPagar.map(c => ({
            id: c.id, descricao: c.descricao || 'Conta', valor: c.valor || 0, vencimento: c.vencimento || '', status: c.status,
            categoria: c.categoria || 'Despesa',
            fornecedor: fornecedores.find(f => f.id === c.fornecedor_id)?.nome || '', fornecedorId: c.fornecedor_id || null,
            recorrente: !!c.recorrente, parcelas: c.recorrente_total_parcelas || null, parcela: c.recorrente_parcela_atual || null,
        })),
        categorias: Object.fromEntries(CATEGORIAS_CONTA.map(c => [c.value, { label: c.label, icone: c.icone, cor: c.cor }])),
        fornecedores: fornecedores.map(f => ({ id: f.id, nome: f.nome || '', tipo: f.tipo || '' })),
        // Faturamento e notas já estão na memória: entram junto, sem consulta.
        empresas: empresasFaturamento.map(e => ({
            id: e.id, nome: e.nome || '', cnpj: isDemo ? '' : (e.cnpj || ''), status: e.status || '', obs: e.observacoes || '',
            criado: (e.created_at || '').slice(0, 10),
        })),
        // Só as pendentes; as concluídas o protótipo pede por período.
        notas: notasFiscais.filter(n => !n.concluido).map(n => notaParaProto(n, isDemo)),
        podeNotas: podeNotas && !isDemo,
    };
}
