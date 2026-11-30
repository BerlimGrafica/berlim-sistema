"use client";
import React, { useContext, useState, useEffect, useMemo, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { flushSync } from 'react-dom';
import { semAcento, contem, campoDeBusca } from '@/lib/utils/busca';
import { supabase } from '@/lib/supabaseClient';
import { STATUSES_PRODUCAO, STATUSES_FINALIZADOS, STATUSES_JA_RETIRADO_DA_FUTURA } from '@/lib/utils/constants';
import { formatarMoeda, parseValorMoeda, valorPagamentoComSinal, valorPagamentoComSinalCentavos, paraCentavos, centavosParaReais, obterDataAtual, adicionarMesData, rotuloCliente } from '@/lib/utils/formatters';
import { itensDoPedido, pagamentosDoPedido, observacoesDoPedido, itensDoOrcamento, observacoesDoOrcamento } from '@/lib/utils/servico';
import { gravarItensPagamentos, clonarItensParaPedido, gravarItensOrcamento } from '@/lib/pedidos/gravacao';
import { gravarPagamentoLote, removerPartesDoLote } from '@/lib/pedidos/lotes';
import { usaTelasNovas } from '@/lib/acesso/telasNovas';
import { buscarClientes, acharTelefoneDuplicado, buscarCadastroClientes } from '@/lib/clientes/busca';
import { avisarPedidosMudados } from '@/lib/pedidos/mudancas';
import { useAuth } from '@/hooks/useAuth';
import { useAlertas } from '@/hooks/useAlertas';
import { usePendencias } from '@/hooks/usePendencias';
import { useChat } from '@/hooks/useChat';
import TelaEntrada from '@/components/TelaEntrada';
import LogoCarregando from '@/components/ui/LogoCarregando';
import { SessaoContext } from '@/context/SessaoContext';
import { UiContext } from '@/context/UiContext';
import { ChatContext } from '@/context/ChatContext';
import { PedidosContext } from '@/context/PedidosContext';
import { OsModalContext } from '@/context/OsModalContext';
import { OrcamentosContext } from '@/context/OrcamentosContext';
import { ClientesContext } from '@/context/ClientesContext';
import { CadastrosContext } from '@/context/CadastrosContext';
import { NotasFiscaisContext } from '@/context/NotasFiscaisContext';
import { FinanceiroContext } from '@/context/FinanceiroContext';
import { ComunicacaoContext } from '@/context/ComunicacaoContext';

export { supabase };

// O antigo contexto único foi fatiado por domínio (ver context/*Context.jsx).
// Toda a lógica continua neste AppProvider; o que mudou é a publicação: cada
// fatia vai num Provider próprio, com valor memoizado, para uma tela assinar
// só o que usa. useAppContext() segue existindo como camada de
// compatibilidade que funde todas as fatias (mesmo comportamento de antes).

// Numeração dos pedidos deve continuar a partir do último número usado no sistema anterior.
const NUMERO_INICIAL_PEDIDO = 17930;

// ---------------------------------------------------------------------------
// O que fica em memória: só as O.S. que alguma tela lê de `pedidos`.
//
// Produção, Início, pendências e alertas só olham O.S. abertas. Baixadas,
// canceladas e abandonadas ficam no banco: a tela O.S. e o Financeiro buscam as
// suas sob demanda, e abrirEdicao() relê a O.S. pelo id. Antes vinham todas as
// O.S. desde janeiro do ano anterior — 1.274 em out/2026, das quais 57 abertas
// —, e essa lista, rebaixada a cada volta à aba, era o grosso do tráfego do
// Supabase.
// ---------------------------------------------------------------------------
// Concluído não está aqui: a O.S. ainda espera a baixa, e o alerta de boleto
// continua olhando para ela.
const STATUSES_ENCERRADOS = STATUSES_FINALIZADOS.filter(s => s !== 'Concluído');
// 1º de janeiro do ano anterior: até onde vão as O.S. concluídas em memória.
const dataDeCorteDaMemoria = () => `${new Date().getFullYear() - 1}-01-01`;
// A mesma regra do filtro de carregarDados(), para a O.S. que chega pelo tempo
// real: em produção, de qualquer data; ou recente e ainda não encerrada.
const ficaNaMemoria = (p) => STATUSES_PRODUCAO.includes(p.status)
    || (!STATUSES_ENCERRADOS.includes(p.status) && (p.data_pedido || '') >= dataDeCorteDaMemoria());

// Voltar à aba depois de quanto tempo fora recarrega tudo (ver aoMudarVisibilidade).
const RECARGA_APOS_ESCONDIDA_MS = 10 * 60 * 1000;

// Espera antes de reassinar um canal que o servidor fechou (ver agendarReassinatura).
// Dobra a cada queda seguida, porque cada volta recarrega os dados: um canal
// instável não pode virar recarga em laço. Ficou de pé por CANAL_ESTAVEL_MS, zera.
const REASSINAR_MIN_MS = 2 * 1000;
const REASSINAR_MAX_MS = 5 * 60 * 1000;
const CANAL_ESTAVEL_MS = 60 * 1000;

// ---------------------------------------------------------------------------
// Tempo real: aplicar o evento, não recarregar o banco.
//
// O payload do Supabase já traz a linha inteira em `new` (e a chave em `old`),
// então dá para atualizar a lista em memória sem nenhuma consulta. Antes, cada
// evento — de QUALQUER tabela — disparava uma varredura de 13 tabelas.
// ---------------------------------------------------------------------------
function aplicarEventoNaLista(setLista, payload, ordenar) {
    setLista(prev => {
        if (payload.eventType === 'DELETE') {
            const idRemovido = payload.old?.id;
            return idRemovido === undefined ? prev : prev.filter(x => x.id !== idRemovido);
        }
        const linha = payload.new;
        if (!linha || linha.id === undefined) return prev;
        const existe = prev.some(x => x.id === linha.id);
        const lista = existe
            ? prev.map(x => (x.id === linha.id ? { ...x, ...linha } : x))
            : [linha, ...prev];
        return ordenar ? [...lista].sort(ordenar) : lista;
    });
}

const porNome = (a, b) => (a.nome || '').localeCompare(b.nome || '');
// A equipe: em ordem alfabética, com quem quase nunca é escolhido como
// responsável no fim (profiles.fim_da_lista, supabase/profiles_fim_da_lista_migration.sql).
// Sem a coluna no banco, fica só a ordem alfabética.
const porEquipe = (a, b) => (a.fim_da_lista ? 1 : 0) - (b.fim_da_lista ? 1 : 0) || porNome(a, b);
const porId = (a, b) => (a.id || 0) - (b.id || 0);
const porOrdem = (a, b) => (a.ordem || 0) - (b.ordem || 0);
const porCriacaoDesc = (a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''));
const porVencimento = (a, b) => String(a.vencimento || '').localeCompare(String(b.vencimento || ''));

export const AppProvider = ({ children }) => {
    const pathname = usePathname();
    const {
        isAdmin, isOperador, isDemo,
        restaurandoSessao,
        usuariosSistema, setUsuariosSistema,
        usuario, setUsuario,
        googleVinculado, vincularGoogle: vincularGoogleBase, desvincularGoogle: desvincularGoogleBase,
        loginInput, setLoginInput,
        senhaInput, setSenhaInput,
        erroLogin, setErroLogin, entrando,
        darkMode, setDarkMode,
        efetuarLogin, entrarComoDemo, entrarComGoogle, logout, toggleDarkMode,
        telaBloqueada, bloquearTela, desbloquearTela, desbloquearComGoogle, liberarTela,
    } = useAuth();
    const [pedidos, setPedidos] = useState([]);
    const [produtos, setProdutos] = useState([]);
    // Flags de primeira carga — controlam os esqueletos das listagens.
    // dadosCarregados vira true quando o primeiro carregarDados() completa e
    // nunca volta a false (refetches do realtime são invisíveis de propósito);
    // as demais cobrem as buscas sob demanda que têm ciclo próprio.
    const [dadosCarregados, setDadosCarregados] = useState(false);
    const [historicoCarregado, setHistoricoCarregado] = useState(false);
    const [clientesCadCarregados, setClientesCadCarregados] = useState(false);
    const [carregandoContasReceber, setCarregandoContasReceber] = useState(false);
    const [carregandoBoletos, setCarregandoBoletos] = useState(false);
    const [draggedProdutoIndex, setDraggedProdutoIndex] = useState(null);
    
    // ESTADOS ORÇAMENTOS
    const [abaOrcamentos, setAbaOrcamentos] = useState('formalizados'); // 'formalizados' | 'pre_prontos'
    const [orcamentosFormalizados, setOrcamentosFormalizados] = useState([]);
    const [orcamentosPreProntos, setOrcamentosPreProntos] = useState([]);
    const [modalOrcamentoPreAberto, setModalOrcamentoPreAberto] = useState(false);
    const [novoOrcamentoPre, setNovoOrcamentoPre] = useState({ id: null, titulo: '', texto: '' });
    const [modalOrcamentoFormalizadoAberto, setModalOrcamentoFormalizadoAberto] = useState(false);
    const [orcamentoFormalizadoEmEdicao, setOrcamentoFormalizadoEmEdicao] = useState(null);
    
    const [clientes, setClientes] = useState([]);
    const [clientesCadastrados, setClientesCadastrados] = useState([]);
    const [totalClientesCad, setTotalClientesCad] = useState(0);
    const [clientesProblema, setClientesProblema] = useState([]);
    // Qual OS pediu o telefone do cliente por último — descarta resposta atrasada
    // de uma OS que o usuário já fechou (ver abrirEdicao).
    const clienteInfoPedidoRef = useRef(null);
    const [fornecedores, setFornecedores] = useState([]);
    const [fornecedoresTerceirizacaoNomes, setFornecedoresTerceirizacaoNomes] = useState([]);
    const [abaCadastros, setAbaCadastros] = useState('clientes');
    const [abaOS, setAbaOS] = useState('abertas');
    const [buscaCadClientes, setBuscaCadClientes] = useState('');
    const [buscaCadProdutos, setBuscaCadProdutos] = useState('');
    const [modalFornecedorAberto, setModalFornecedorAberto] = useState(false);
    const [novoFornecedor, setNovoFornecedor] = useState({ id: null, nome: '', contato: '', observacoes: '', tipo: 'Produção' });
    const [paginaClientes, setPaginaClientes] = useState(1);
    const [letraFiltroCliente, setLetraFiltroCliente] = useState('');
    
    const [notasFiscais, setNotasFiscais] = useState([]);
    const [filtroNotas, setFiltroNotas] = useState('pendentes');
    const [buscaNotaFiscal, setBuscaNotaFiscal] = useState('');
    const [paginaNotasFiscais, setPaginaNotasFiscais] = useState(1);
    const [modalNotaFiscalAberto, setModalNotaFiscalAberto] = useState(false);
    const [notaFiscalEmEdicao, setNotaFiscalEmEdicao] = useState(null);
    const [salvandoNotaFiscal, setSalvandoNotaFiscal] = useState(false);

    

    // Filtros
    const [buscaHistoricoText, setBuscaHistoricoText] = useState('');
    
    // Paginação
    const [paginaHistorico, setPaginaHistorico] = useState(1);
    const [pedidosHistorico, setPedidosHistorico] = useState([]);
    const [totalPedidosHistorico, setTotalPedidosHistorico] = useState(0);
    const [ordenacaoHistoricoOS, setOrdenacaoHistoricoOS] = useState('desc');
    const [triggerRealtime, setTriggerRealtime] = useState(0);
    const itensPorPagina = 50;

    // pedidos e pedidosHistorico são duas visões da mesma tabela: as O.S. abertas,
    // carregadas de uma vez, e a página filtrada que o Histórico/Baixa monta no
    // servidor. Toda gravação precisa alcançar as duas — mexer só na primeira
    // deixava a segunda entregando a versão anterior da O.S. a quem clicasse
    // nela. Só altera quem já está em cada lista: inserir uma O.S. nova por aqui
    // furaria o filtro e a contagem de páginas do Histórico, que são resolvidos
    // no servidor.
    const aplicarNasListasDePedidos = (id, atualizar) => {
        setPedidos(prev => prev.map(p => (p.id === id ? atualizar(p) : p)));
        setPedidosHistorico(prev => prev.map(p => (p.id === id ? atualizar(p) : p)));
    };
    const removerDasListasDePedidos = (id) => {
        setPedidos(prev => prev.filter(p => p.id !== id));
        setPedidosHistorico(prev => prev.filter(p => p.id !== id));
    };
    const [dataFiltroInicio, setDataFiltroInicio] = useState('');
    const [dataFiltroFim, setDataFiltroFim] = useState('');

    const [buscaProducaoText, setBuscaProducaoText] = useState('');

    // Contas a Pagar navega mês a mês, não por intervalo: 'AAAA-MM', ou ''
    // para ver o período inteiro. Abre no mês corrente, que é onde o trabalho
    // acontece — antes abria em "todo o período" e exigia filtrar toda vez.
    const [mesContasPagar, setMesContasPagar] = useState(() => obterDataAtual().slice(0, 7));
    const [dataFiltroContasReceberInicio, setDataFiltroContasReceberInicio] = useState('');
    const [dataFiltroContasReceberFim, setDataFiltroContasReceberFim] = useState('');
    const [dataFiltroBoletosInicio, setDataFiltroBoletosInicio] = useState('');
    const [dataFiltroBoletosFim, setDataFiltroBoletosFim] = useState('');
    const [pedidosSaldoDevedor, setPedidosSaldoDevedor] = useState([]);
    const [pedidosBoleto, setPedidosBoleto] = useState([]);

    // Financeiro Expandido e Alertas
    const [abaFinanceiro, setAbaFinanceiro] = useState('contas_pagar');
    const [abaVendas, setAbaVendas] = useState('geral');
    const [produtosSelecionadosGrafico, setProdutosSelecionadosGrafico] = useState(null);
    const [contasPagar, setContasPagar] = useState([]);
    const [calculadoraAtiva, setCalculadoraAtiva] = useState('banner');
    const [modalContaAberto, setModalContaAberto] = useState(false);
    const [novaConta, setNovaConta] = useState({ id: null, descricao: '', valor: '', vencimento: '', status: 'Pendente', recorrente: false, recorrente_total_parcelas: null, recorrente_parcela_atual: 1, categoria: 'Despesa', fornecedor_id: null });
    
    const [empresasFaturamento, setEmpresasFaturamento] = useState([]);
    const [modalEmpresaFaturamentoAberto, setModalEmpresaFaturamentoAberto] = useState(false);
    const [novaEmpresaFaturamento, setNovaEmpresaFaturamento] = useState({ id: null, nome: '', cnpj: '', status: 'Aprovado' });
    const {
        toasts, removerToast, avisar,
        pendingConfirm, confirmar, resolverConfirm,
        modalAlertasAberto, setModalAlertasAberto,
        ehUsuario,
    } = useAlertas(usuario);
    // Envolve os retornos de useAuth() com avisar() — useAuth() roda antes de
    // useAlertas() no corpo do componente, então não tem acesso a avisar ainda.
    const vincularGoogle = async () => {
        const erro = await vincularGoogleBase();
        if (erro) avisar('Não foi possível vincular a conta Google: ' + erro, 'erro');
    };
    const desvincularGoogle = async () => {
        const erro = await desvincularGoogleBase();
        if (erro) avisar('Não foi possível desvincular a conta Google: ' + erro, 'erro');
    };

    // Menu de contexto (clique direito) genérico — qualquer tabela monta sua
    // própria lista de itens e chama abrirContextMenu(e, itens); o componente
    // visual (ContextMenu.jsx) cuida de posição, fechamento e é o mesmo em todo o app.
    const [contextMenu, setContextMenu] = useState(null); // { x, y, itens } | null
    const abrirContextMenu = (e, itens) => {
        e.preventDefault();
        e.stopPropagation();
        setContextMenu({ x: e.clientX, y: e.clientY, itens });
    };
    const fecharContextMenu = () => setContextMenu(null);
    const {
        chatAberto, setChatAberto,
        chatMensagens, setChatMensagens,
        chatNaoLidas,
        enviandoChat,
        carregarChat, nomeDoUsuarioChat, abrirChat, enviarMensagemChat, excluirMensagemChat,
    } = useChat(usuario, usuariosSistema, avisar);

    // === COMUNICAÇÃO INTERNA ===
    const [abaComunicacao, setAbaComunicacao] = useState('requisicoes');
    const [requisicoesMaterial, setRequisicoesMaterial] = useState([]);
    const [tarefasInternas, setTarefasInternas] = useState([]);
    const [linksPagamento, setLinksPagamento] = useState([]);
    
    // Pendências: o que esta pessoa precisa resolver AGORA, derivado das listas
    // acima em vez de gravado quando algo aconteceu. Ver lib/alertas/pendencias.js.
    const pendencias = usePendencias(
        { usuario, pedidos, contasPagar, notasFiscais, tarefasInternas, requisicoesMaterial, linksPagamento, empresasFaturamento },
        avisar,
        setModalAlertasAberto,
    );

    const [modalRequisicaoAberto, setModalRequisicaoAberto] = useState(false);
    const [novaRequisicao, setNovaRequisicao] = useState({ id: null, itens: '', observacoes: '', status: 'Pendente' });
    
    const [modalTarefaAberto, setModalTarefaAberto] = useState(false);
    const [novaTarefa, setNovaTarefa] = useState({ id: null, titulo: '', descricao: '', responsavel: '', prazo: '', status: 'Pendente', fixa: false });
    
    const [modalLinkAberto, setModalLinkAberto] = useState(false);
    const [novoLink, setNovoLink] = useState({ id: null, titulo: '', link: '', valor: '', cliente: '', status: 'Ativo' });

    const [modalAberto, setModalAberto] = useState(false);
    const [salvandoOS, setSalvandoOS] = useState(false);
    const [osParaImprimir, setOsParaImprimir] = useState(null);
    const [orcamentoParaImprimir, setOrcamentoParaImprimir] = useState(null);
    const [pedidoEmEdicao, setPedidoEmEdicao] = useState(null); 
    const [idOrcamentoOrigem, setIdOrcamentoOrigem] = useState(null);

    const [itensPedido, setItensPedido] = useState([]);
    const [itemAtual, setItemAtual] = useState({ nome: '', descricao: '', valor: '', desconto: '', local_producao: 'Berlim', id_produto: null });

    const [buscaCliente, setBuscaCliente] = useState('');
    // Guarda o telefone do cliente exatamente clicado no dropdown (não re-busca por
    // nome depois) — pedidos guardam cliente como texto solto, então quando existe
    // mais de um cliente com o mesmo nome, buscar de novo por nome é ambíguo e pode
    // pegar o registro errado. null = nenhuma seleção confirmada nesta sessão (cai
    // no melhor-esforço por nome, mesmo comportamento de antes).
    const [clienteSelecionadoInfo, setClienteSelecionadoInfo] = useState(null);
    const [clienteDropdownAberto, setClienteDropdownAberto] = useState(false);
    const [buscaProduto, setBuscaProduto] = useState('');
    const [produtoDropdownAberto, setProdutoDropdownAberto] = useState(false);

    const [pagamentosPedido, setPagamentosPedido] = useState([]);
    const [novoPagamento, setNovoPagamento] = useState({ valor: '', forma: 'PIX', parcelas: 1, instituicao: 'Itaú', bandeira: '', data: obterDataAtual() });

    const [novoPedido, setNovoPedido] = useState({
        cliente: '', cliente_id: null, servico: '', valor_total: '',
        status: 'Produzir', data_pedido: obterDataAtual(),
        prazo: '', prazo_hora: '', responsavel: '', local_producao: 'Berlim', aprovado: false,
        entrega: false
    });
    const [outrasOSAbertas, setOutrasOSAbertas] = useState([]);

    const [modalProdutoAberto, setModalProdutoAberto] = useState(false);
    const [salvandoProduto, setSalvandoProduto] = useState(false);
    const [novoProduto, setNovoProduto] = useState({ id: null, nome: '', texto_padrao: '', preco_base: '' });

    const [modalClienteAberto, setModalClienteAberto] = useState(false);
    const [salvandoCliente, setSalvandoCliente] = useState(false);
    const [novoCliente, setNovoCliente] = useState({ id: null, nome: '', telefone: '', email: '', observacoes: '', cliente_problema: false });

    const [modalUsuarioAberto, setModalUsuarioAberto] = useState(false);
    // `telas: null` = segue o padrão do cargo (ver lib/acesso/telas.js). Uma
    // conta nova nasce assim; a lista própria só existe se o administrador
    // ligar "Personalizar" no modal.
    const [novoUsuario, setNovoUsuario] = useState({ id: null, nome: '', email: '', senha: '', nivel: 'Atendimento', telas: null });

    // Espelho de `pedidos` para consulta dentro dos tratadores de tempo real,
    // que capturam o estado da renderização em que foram registrados.
    const pedidosRef = useRef([]);
    pedidosRef.current = pedidos;
    // Mesmo motivo, para o perfil da sessão: o tratador de `profiles` precisa
    // saber de quem é a linha que acabou de mudar.
    const usuarioRef = useRef(null);
    usuarioRef.current = usuario;

    // Coalescedor de rajadas: salvar uma O.S. regrava todos os itens e
    // pagamentos (delete + insert), o que produz uma dezena de eventos em
    // poucos milissegundos. Sem isso, cada evento viraria uma consulta.
    const timersRealtimeRef = useRef({});
    // As O.S. que mudaram desde o último aviso (ver marcarParaRebuscar).
    const pedidosMudadosRef = useRef(new Set());
    const agendarRealtime = (chave, fn, ms = 350) => {
        clearTimeout(timersRealtimeRef.current[chave]);
        timersRealtimeRef.current[chave] = setTimeout(fn, ms);
    };

    useEffect(() => {
        if (!usuario) return;

        carregarDados();
        carregarChat();

        // Busca UMA O.S. com seus filhos — usada quando itens/pagamentos mudaram,
        // ou quando outra pessoa criou uma O.S. nova (o payload de um evento não
        // traz tabelas filhas).
        const sincronizarPedido = async (pedidoId) => {
            const { data } = await supabase
                .from('pedidos') .select('*, pedido_itens(*), pedido_pagamentos(*)') .eq('id', pedidoId)
                .maybeSingle();
            if (!data) return;
            // Um pagamento lançado numa O.S. já baixada não a traz para a memória.
            setPedidos(prev => prev.some(p => p.id === data.id)
                ? prev.map(p => (p.id === data.id ? { ...p, ...data } : p))
                : (ficaNaMemoria(data) ? [data, ...prev] : prev));
            setPedidosHistorico(prev => prev.map(p => (p.id === data.id ? { ...p, ...data } : p)));
        };
        const agendarSincronia = (pedidoId) => {
            if (pedidoId) agendarRealtime(`pedido-${pedidoId}`, () => sincronizarPedido(pedidoId));
        };
        // Telas com busca própria (Histórico, Contas a Receber, Boletos, clientes
        // problemáticos) reagem a este contador. Agrupado para que uma rajada de
        // eventos resulte numa única rodada de consultas. Junto vão as O.S. que
        // mudaram (lib/pedidos/mudancas.js), para quem relê só elas; '*' marca
        // um evento que não disse de qual O.S. era.
        const marcarParaRebuscar = (pedidoId) => {
            if (pedidoId != null) pedidosMudadosRef.current.add(pedidoId);
            agendarRealtime('trigger', () => {
                const mudados = pedidosMudadosRef.current;
                pedidosMudadosRef.current = new Set();
                avisarPedidosMudados([...mudados].filter(id => id !== '*'), mudados.has('*'));
                setTriggerRealtime(prev => prev + 1);
            });
        };

        // Um tratador por tabela. O que não está aqui é simplesmente ignorado.
        const tratadores = {
            pedidos: (payload) => {
                if (payload.eventType === 'UPDATE') {
                    // "Avisar Cliente" e o prazo da Futura viraram pendências
                    // derivadas (lib/alertas/pendencias.js): entram e saem da
                    // lista conforme o status da O.S., sem nada a disparar nem a
                    // remover à mão aqui.
                }

                if (payload.eventType === 'DELETE') {
                    if (payload.old?.id !== undefined) removerDasListasDePedidos(payload.old.id);
                } else if (payload.eventType === 'INSERT') {
                    agendarSincronia(payload.new.id);
                } else {
                    const anterior = pedidosRef.current.find(p => p.id === payload.new.id);
                    // Mescla preservando pedido_itens/pedido_pagamentos, que não vêm
                    // no payload por serem tabelas separadas.
                    aplicarNasListasDePedidos(payload.new.id, p => ({ ...p, ...payload.new }));
                    // Valor total diferente significa carrinho mexido — só aí vale
                    // buscar os filhos. Edição de status/prazo/responsável, que é o
                    // caso comum, não custa consulta nenhuma.
                    if (anterior && anterior.valor_total !== payload.new.valor_total) agendarSincronia(payload.new.id);
                    // Fora da memória e reaberta (uma baixada que volta para a
                    // Produção, por exemplo): entra inteira, com itens e
                    // pagamentos, sem esperar a próxima recarga.
                    else if (!anterior && ficaNaMemoria(payload.new)) agendarSincronia(payload.new.id);
                }
                marcarParaRebuscar(payload.new?.id ?? payload.old?.id ?? '*');
            },

            pedido_itens: (payload) => {
                const pedidoId = payload.new?.pedido_id ?? payload.old?.pedido_id;
                agendarSincronia(pedidoId);
                // Sem isto o Histórico não refazia a busca quando o carrinho mudava,
                // e continuava exibindo o resumo antigo dos itens.
                marcarParaRebuscar(pedidoId ?? '*');
            },

            pedido_pagamentos: (payload) => {
                const pedidoId = payload.new?.pedido_id ?? payload.old?.pedido_id;
                agendarSincronia(pedidoId);
                marcarParaRebuscar(pedidoId ?? '*');
            },

            notas_fiscais: (payload) => aplicarEventoNaLista(setNotasFiscais, payload, porCriacaoDesc),

            chat_mensagens: (payload) => {
                if (payload.eventType === 'INSERT') {
                    // Só entrega a mensagem. A contagem de não lidas é derivada
                    // dela em hooks/useChat.js, então ela fica certa mesmo quando
                    // este evento não chega e a mensagem só aparece na recarga.
                    setChatMensagens(prev => prev.some(m => m.id === payload.new.id) ? prev : [...prev, payload.new]);
                } else if (payload.eventType === 'DELETE') {
                    setChatMensagens(prev => prev.filter(m => m.id !== payload.old.id));
                }
            },

            // Cadastros e listas simples: o payload basta, sem consulta nenhuma.
            produtos: (payload) => aplicarEventoNaLista(setProdutos, payload, porOrdem),
            profiles: (payload) => {
                aplicarEventoNaLista(setUsuariosSistema, payload, porEquipe);
                // O perfil da sessão foi lido uma vez, no login. Sem isto, tirar
                // ou dar uma tela a alguém só valeria no próximo login dela — e
                // o administrador não teria como saber disso. Aqui a mudança
                // chega à pessoa conectada na hora: o menu se refaz sozinho.
                if (payload.eventType === 'UPDATE' && payload.new?.id === usuarioRef.current?.id) {
                    setUsuario(prev => (prev ? { ...prev, ...payload.new } : prev));
                }
            },
            fornecedores: (payload) => aplicarEventoNaLista(setFornecedores, payload, porId),
            fornecedores_terceirizacao_nomes: (payload) => aplicarEventoNaLista(setFornecedoresTerceirizacaoNomes, payload, porId),
            orcamentos_formalizados: (payload) => aplicarEventoNaLista(setOrcamentosFormalizados, payload, porCriacaoDesc),
            orcamentos_pre_prontos: (payload) => aplicarEventoNaLista(setOrcamentosPreProntos, payload, porCriacaoDesc),

            // As telas de clientes buscam sob demanda (paginadas/por busca), então
            // basta pedir que elas rebusquem.
            clientes: () => marcarParaRebuscar(),

            tarefas_internas: (payload) => aplicarEventoNaLista(setTarefasInternas, payload, porCriacaoDesc),
            requisicoes_material: (payload) => aplicarEventoNaLista(setRequisicoesMaterial, payload, porCriacaoDesc),
            links_pagamento: (payload) => aplicarEventoNaLista(setLinksPagamento, payload, porCriacaoDesc),
            contas_pagar: (payload) => aplicarEventoNaLista(setContasPagar, payload, porVencimento),
            empresas_faturamento: (payload) => aplicarEventoNaLista(setEmpresasFaturamento, payload, porNome),
        };

        // UMA assinatura para todo o schema, com despacho por tabela. Assinar
        // tabela a tabela estourava o limite de assinaturas por canal do Supabase
        // — e, quando isso acontece, o canal inteiro é recusado e o sistema fica
        // sem tempo real nenhum, silenciosamente.
        // Vira true na primeira inscrição; a partir daí, todo SUBSCRIBED é uma
        // reinscrição depois de o canal ter caído.
        let jaHouveConexao = false;
        let canalRealTime = null;
        let encerrado = false;
        let reassinando = false;
        let reassinarAoVoltar = false;
        let timerReassinar = null;
        let tentativas = 0;
        let assinouEm = 0;
        let escondidaDesde = document.visibilityState === 'hidden' ? Date.now() : null;

        const assinar = () => {
            assinouEm = Date.now();
            const canal = supabase
                .channel('mudancas-banco') .on('postgres_changes', { event: '*', schema: 'public' }, (payload) => {
                    const tratar = tratadores[payload.table];
                    if (tratar) tratar(payload);
                });
            canalRealTime = canal;
            canal.subscribe((status) => {
                // Trocar de canal também avisa CLOSED: o antigo não conta mais.
                if (canal !== canalRealTime) return;
                if (status === 'SUBSCRIBED') {
                    // Reconexão não recupera o passado: o Postgres não reenvia o
                    // que aconteceu enquanto o socket esteve fora, e a biblioteca
                    // só refaz a inscrição. Uma tela que fica aberta e visível o
                    // dia inteiro — a de Produção, no balcão — voltava a receber
                    // eventos novos mas seguia exibindo o estado de antes da
                    // queda, sem nada na tela indicando isso. A recarga na volta
                    // fecha essa lacuna. O visibilitychange abaixo cobre só quem
                    // troca de aba; para essa tela ele nunca dispara.
                    if (jaHouveConexao) { carregarDados(); carregarChat(); }
                    jaHouveConexao = true;
                    return;
                }
                // Sem isto, uma falha de assinatura passa despercebida: a tela
                // simplesmente para de atualizar sozinha, sem nenhum sinal.
                if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
                    console.error('Tempo real indisponível (' + status + '). A tela só atualiza ao recarregar.');
                }
                // Erro e timeout a biblioteca refaz sozinha; canal fechado, não.
                // É o que acontece quando o token vence: o supabase-js só renova
                // o token com a aba visível, então uma aba que passa mais de uma
                // hora escondida volta com o canal fechado pelo servidor. A
                // conexão segue aberta e nenhum erro aparece: a tela só parava de
                // receber, e nada além do F5 trazia o canal de volta.
                if (status === 'CLOSED') agendarReassinatura();
            });
        };

        const reassinar = async () => {
            if (encerrado || reassinando) return;
            reassinando = true;
            clearTimeout(timerReassinar);
            timerReassinar = null;
            const antigo = canalRealTime;
            canalRealTime = null;
            // O nome do canal é fixo: enquanto o antigo estiver registrado,
            // channel() devolve ele mesmo em vez de criar outro.
            if (antigo) await supabase.removeChannel(antigo);
            // Com o token vencido a entrada seria recusada: garante o renovado.
            await supabase.auth.getSession().catch(() => null);
            reassinando = false;
            if (!encerrado) assinar();
        };

        const agendarReassinatura = () => {
            if (encerrado || timerReassinar !== null) return;
            // Escondida, o token não renova e a tentativa seria recusada.
            if (document.visibilityState === 'hidden') { reassinarAoVoltar = true; return; }
            if (Date.now() - assinouEm >= CANAL_ESTAVEL_MS) tentativas = 0;
            const espera = Math.min(REASSINAR_MAX_MS, REASSINAR_MIN_MS * 2 ** tentativas);
            tentativas += 1;
            timerReassinar = setTimeout(reassinar, espera);
        };

        // Redundância pro Realtime: se a aba ficar em segundo plano por um tempo, o
        // navegador pode suspender a conexão e perder eventos nesse meio-tempo. Ao
        // voltar a ficar visível, refaz o canal, e o SUBSCRIBED acima recarrega tudo
        // pra garantir que não ficou nada desatualizado (novo produto, pedido, etc.).
        //
        // Só depois de RECARGA_APOS_ESCONDIDA_MS fora. Recarregar em toda volta —
        // ir ao WhatsApp e voltar, desbloquear o celular — repetia a carga inteira
        // dezenas de vezes por dia por pessoa. Numa saída curta o canal continua de
        // pé e os eventos chegam; se ele cair, a reinscrição acima já recarrega.
        function aoMudarVisibilidade() {
            if (document.visibilityState === 'hidden') {
                escondidaDesde = Date.now();
                return;
            }
            const ficouMuitoTempoFora = escondidaDesde !== null && Date.now() - escondidaDesde >= RECARGA_APOS_ESCONDIDA_MS;
            escondidaDesde = null;
            if (ficouMuitoTempoFora || reassinarAoVoltar) {
                reassinarAoVoltar = false;
                reassinar();
            }
        }

        assinar();
        document.addEventListener('visibilitychange', aoMudarVisibilidade);

        // Desliga o radar se o usuário fizer logoff
        return () => {
            encerrado = true;
            clearTimeout(timerReassinar);
            document.removeEventListener('visibilitychange', aoMudarVisibilidade);
            if (canalRealTime) supabase.removeChannel(canalRealTime);
            Object.values(timersRealtimeRef.current).forEach(clearTimeout);
            timersRealtimeRef.current = {};
        };
    // Pelo id, e não pelo objeto do perfil: qualquer mudança no perfil (foto,
    // telas, nome) cria um objeto novo, e com ele o efeito refazia a carga
    // inteira e o canal a cada vez — em todas as abas da pessoa. Nada aqui lê
    // outro campo do perfil; o tratador de profiles usa usuarioRef.
    }, [usuario?.id]);

    // Rede de segurança só do chat.
    //
    // As duas redundâncias acima dependem de um SINAL: o canal reportar que caiu
    // e voltou, ou a aba sair e voltar. Nenhuma das duas cobre o caso em que o
    // canal continua se dizendo conectado e simplesmente para de entregar, numa
    // tela que fica aberta o dia inteiro — que é justamente quando alguém manda
    // mensagem e ela não chega em máquina nenhuma.
    //
    // Releitura periódica resolve sem depender de sinal. É só o chat porque a
    // consulta é uma só e limitada a 200 linhas; carregarDados() pagina a base
    // inteira e seria caro demais para rodar em laço.
    useEffect(() => {
        if (!usuario) return;
        const relogio = setInterval(() => {
            if (document.visibilityState === 'visible') carregarChat();
        }, 60000);
        return () => clearInterval(relogio);
    }, [usuario]);


    // Casa só pelo cliente_id, em OS e em orçamento. Comparar por nome marcava
    // homônimo errado — o cadastro tem dezenas de "Lucas"/"Silvana", então uma
    // venda de balcão com o nome anotado virava "cliente problemático" por causa
    // de outra pessoa, e o aviso deixava de significar qualquer coisa.
    // `nome` continua na assinatura só pelos call sites; não é mais consultado.
    // É chamada durante a renderização das tabelas, então NÃO entra no pacote de
    // ações estáveis: a identidade precisa mudar junto com clientesProblema para
    // a fatia de clientes invalidar e as linhas re-renderizarem com o aviso certo.
    const isClienteProblema = useMemo(() => (nome, clienteId) => {
        if (!clienteId) return false;
        return clientesProblema.some(c => c.id === clienteId);
    }, [clientesProblema]);


    // === CHAT DA EQUIPE e AVISOS ===
    // Chat e avisos efêmeros vivem em hooks/useChat.js e hooks/useAlertas.js; o que
    // a pessoa precisa fazer é derivado em lib/alertas/pendencias.js.

    async function carregarDados() {
        let todosPedidos = [];
        let from = 0;
        let limit = 1000;
        let fetchMore = true;

        // Só as O.S. abertas (ver ficaNaMemoria, no topo do arquivo).
        const dataCorte = dataDeCorteDaMemoria();
        const encerrados = STATUSES_ENCERRADOS.map(s => `"${s}"`).join(',');

        // Rede de segurança da janela de data: uma O.S. ainda em produção nunca
        // pode sumir da tela só por ser antiga. Derivada de STATUSES_PRODUCAO —
        // nunca redigitar a lista aqui: a versão escrita à mão citava três
        // status que nunca existiram (Arte, Impressão, Acabamento) e deixava de
        // fora sete que existem, entre eles "Produção", cobrindo 2 das 9 etapas.
        // Aspas duplas porque os status têm espaço (mesmo formato usado no
        // filtro do Histórico).
        const redeStatusAtivos = STATUSES_PRODUCAO.map(s => `"${s}"`).join(',');

        const hoje = new Date();
        hoje.setHours(0, 0, 0, 0);
        const amanha = new Date(hoje);
        amanha.setDate(amanha.getDate() + 1);
        const hojeStr = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0') + '-' + String(hoje.getDate()).padStart(2, '0');
        const amanhaStr = amanha.getFullYear() + '-' + String(amanha.getMonth() + 1).padStart(2, '0') + '-' + String(amanha.getDate()).padStart(2, '0');
        const statusIgnorados = STATUSES_FINALIZADOS;
        // Alerta de boleto não pode ignorar "Concluído": o serviço pode estar pronto
        // com o boleto ainda em aberto. Só sai do radar quando a OS é encerrada de
        // fato (Finalizado/Cancelado/Abandonado).
        const statusIgnoradosBoleto = STATUSES_FINALIZADOS.filter(s => s !== 'Concluído');

        while (fetchMore) {
            const { data: batch, error } = await supabase
                .from('pedidos') .select('*, pedido_itens(*), pedido_pagamentos(*)')
                .or(`status.in.(${redeStatusAtivos}),and(data_pedido.gte.${dataCorte},status.not.in.(${encerrados}))`)
                .order('id', { ascending: false })
                .range(from, from + limit - 1);
                
            if (error) {
                console.error('Erro ao buscar pedidos:', error);
                break;
            }
            if (batch && batch.length > 0) {
                todosPedidos = [...todosPedidos, ...batch];
                if (batch.length < limit) {
                    fetchMore = false;
                } else {
                    from += limit;
                }
            } else {
                fetchMore = false;
            }
        }
        if (todosPedidos.length > 0) {
            // Regra de pedidos Abandonados (Em Retirada por mais de 31 dias)
            const pedidosParaAbandonar = todosPedidos.filter(p => {
                if (p.status !== 'Retirada' || !p.data_retirada) return false;
                const partes = p.data_retirada.split('-');
                if (partes.length !== 3) return false;
                const dataRetirada = new Date(partes[0], partes[1] - 1, partes[2]);
                const diasEmRetirada = Math.floor((hoje - dataRetirada) / (1000 * 60 * 60 * 24));
                return diasEmRetirada > 31;
            });
            if (pedidosParaAbandonar.length > 0) {
                pedidosParaAbandonar.forEach(async p => {
                    await supabase.from('pedidos').update({status: 'Abandonado'}).eq('id', p.id);
                });
                pedidosParaAbandonar.forEach(p => p.status = 'Abandonado');
            }

            setPedidos(todosPedidos);

            // Os alertas de prazo da Futura, boleto a vencer e O.S. parada na
            // retirada saíram daqui: viraram pendências derivadas (ver
            // lib/alertas/pendencias.js), reavaliadas a cada mudança de dado em
            // vez de disparadas uma vez por carregamento.


        }
        
        const { data: listaProdutos } = await supabase.from('produtos').select('*').order('ordem', { ascending: true });
        if (listaProdutos) setProdutos(listaProdutos);
        
        // Clientes não são mais puxados integralmente aqui.

        const { data: listaUsuarios } = await supabase.from('profiles').select('*').order('nome', { ascending: true });
        if (listaUsuarios) setUsuariosSistema([...listaUsuarios].sort(porEquipe));

        const { data: listaNotas } = await supabase.from('notas_fiscais').select('*').order('created_at', { ascending: false });
        if (listaNotas) {
            setNotasFiscais(listaNotas);
        }
        
        const { data: listaEmpresasFaturamento } = await supabase.from('empresas_faturamento').select('*').order('nome', { ascending: true });
        if (listaEmpresasFaturamento) {
            setEmpresasFaturamento(listaEmpresasFaturamento);
        }

        const { data: listaContas, error: erroContas } = await supabase.from('contas_pagar').select('*').order('vencimento', { ascending: true });
        if (!erroContas && listaContas) {
            setContasPagar(listaContas);
        }

        const { data: listaFornecedores } = await supabase.from('fornecedores').select('*').order('id', { ascending: true });
        if (listaFornecedores) setFornecedores(listaFornecedores);

        const { data: listaFornecedoresTerc } = await supabase.from('fornecedores_terceirizacao_nomes').select('*').order('id', { ascending: true });
        if (listaFornecedoresTerc) setFornecedoresTerceirizacaoNomes(listaFornecedoresTerc);

        const { data: listaOrcF } = await supabase.from('orcamentos_formalizados').select('*, orcamento_itens(*)').order('created_at', { ascending: false });
        if (listaOrcF) setOrcamentosFormalizados(listaOrcF);

        const { data: listaOrcPP } = await supabase.from('orcamentos_pre_prontos').select('*').order('created_at', { ascending: false });
        if (listaOrcPP) setOrcamentosPreProntos(listaOrcPP);

        const { data: listaReq } = await supabase.from('requisicoes_material').select('*').order('created_at', { ascending: false }).limit(150);
        if (listaReq) setRequisicoesMaterial(listaReq);

        const { data: listaTar } = await supabase.from('tarefas_internas').select('*').order('created_at', { ascending: false }).limit(150);
        if (listaTar) {
            const listaTarAtualizada = await resetarTarefasFixasDoDia(listaTar);
            setTarefasInternas(listaTarAtualizada);
        }

        const { data: listaLnk } = await supabase.from('links_pagamento').select('*').order('created_at', { ascending: false }).limit(150);
        if (listaLnk) {
            setLinksPagamento(listaLnk);
        }

        setDadosCarregados(true);
    }
    
    // Reseta a página do histórico quando o filtro muda. Ajustado durante a
    // renderização (em vez de num useEffect) para não disparar um commit extra.
    // A aba entra aqui junto com os filtros: cada uma tem um número diferente de
    // páginas, então guardar a página ao trocar de aba levava a um range vazio —
    // sair da página 3 de "À dar Baixa" (208 O.S.) para "Baixadas" (21) mostrava
    // uma lista vazia, como se não houvesse nada ali.
    const [filtroHistoricoAnterior, setFiltroHistoricoAnterior] = useState({ abaOS, buscaHistoricoText, dataFiltroInicio, dataFiltroFim, ordenacaoHistoricoOS });
    if (filtroHistoricoAnterior.abaOS !== abaOS || filtroHistoricoAnterior.buscaHistoricoText !== buscaHistoricoText || filtroHistoricoAnterior.dataFiltroInicio !== dataFiltroInicio || filtroHistoricoAnterior.dataFiltroFim !== dataFiltroFim || filtroHistoricoAnterior.ordenacaoHistoricoOS !== ordenacaoHistoricoOS) {
        setFiltroHistoricoAnterior({ abaOS, buscaHistoricoText, dataFiltroInicio, dataFiltroFim, ordenacaoHistoricoOS });
        if (paginaHistorico !== 1) setPaginaHistorico(1);
    }

    // Só com a tela O.S. aberta. A busca reage ao tempo real (triggerRealtime) e
    // rodava em todo computador conectado a cada O.S. salva por qualquer pessoa,
    // mesmo em quem estava na Produção: 50 O.S. completas por vez.
    // Quem usa as telas novas (lib/acesso/telasNovas.js) vê nestes endereços a
    // versão nova, que busca o próprio dado: as buscas da tela atual abaixo
    // ficam paradas para essa pessoa, em vez de baixar o que ninguém vê.
    const telasNovas = usaTelasNovas(usuario);

    useEffect(() => {
        if (!usuario || telasNovas || pathname !== '/baixa') return;

        async function fetchHistorico() {
            // Traz itens e pagamentos COMPLETOS. A tabela em si só precisaria do
            // nome do item para a coluna "Serviço (Resumo)", mas a mesma linha é
            // entregue a abrirEdicao() no clique — e o modal grava de volta o que
            // recebeu. Com a projeção parcial, abrir e salvar uma O.S. daqui zerava
            // valor/descrição/produto de cada item e apagava todos os pagamentos,
            // porque os campos ausentes viravam 0/null na conversão de volta.
            let query = supabase.from('pedidos').select('*, pedido_itens(*), pedido_pagamentos(*)', { count: 'exact' });
            
            if (abaOS === 'abertas') {
                query = query.not('status', 'in', '("Concluído","Finalizado","Cancelado","Abandonado")');
            } else if (abaOS === 'concluidas') {
                query = query.eq('status', 'Concluído');
            } else if (abaOS === 'finalizadas') {
                query = query.eq('status', 'Finalizado');
            } else if (abaOS === 'canceladas') {
                const quinzeDiasAtras = new Date();
                quinzeDiasAtras.setDate(quinzeDiasAtras.getDate() - 15);
                query = query.eq('status', 'Cancelado').gte('cancelado_em', quinzeDiasAtras.toISOString());
            } else if (abaOS === 'abandonadas') {
                query = query.eq('status', 'Abandonado');
            }

            // Removido o filtro de operador para que Atendimento e Produção possam ver tudo na aba OS

            if (buscaHistoricoText) {
                const isNum = !isNaN(buscaHistoricoText);
                const { coluna, termo } = await campoDeBusca(supabase, 'cliente', buscaHistoricoText);
                if (isNum) {
                    // O id continua saindo do texto original: normalizar um
                    // número não muda nada, mas deixa claro de onde ele vem.
                    query = query.or(`${coluna}.ilike.%${termo}%,id.eq.${buscaHistoricoText}`);
                } else {
                    query = query.ilike(coluna, `%${termo}%`);
                }
            }

            if (dataFiltroInicio) query = query.gte('data_pedido', dataFiltroInicio);
            if (dataFiltroFim) query = query.lte('data_pedido', dataFiltroFim);

            query = query.order('id', { ascending: ordenacaoHistoricoOS === 'asc' });

            const from = (paginaHistorico - 1) * itensPorPagina;
            const to = from + itensPorPagina - 1;
            query = query.range(from, to);

            const { data, count, error } = await query;
            if (!error && data) {
                setPedidosHistorico(data);
                if (count !== null) setTotalPedidosHistorico(count);
            }
            // Mesmo com erro: melhor a lista vazia do que esqueleto eterno.
            setHistoricoCarregado(true);
        }

        // A espera é para a digitação na busca; ao entrar na tela, busca já.
        const timeout = setTimeout(fetchHistorico, buscaHistoricoText ? 300 : 0);
        return () => clearTimeout(timeout);
    }, [usuario, telasNovas, pathname, abaOS, paginaHistorico, buscaHistoricoText, dataFiltroInicio, dataFiltroFim, triggerRealtime, ordenacaoHistoricoOS]);

    useEffect(() => {
        if (!usuario) return;
        async function fetchProblemas() {
            const { data } = await supabase.from('clientes').select('id, nome').eq('cliente_problema', true);
            if (data) setClientesProblema(data);
        }
        fetchProblemas();
    }, [usuario, triggerRealtime]);

    // Limpa os resultados assim que a busca fica vazia, ajustado durante a
    // renderização (em vez de num useEffect) para não disparar um commit extra.
    const [buscaClienteAnterior, setBuscaClienteAnterior] = useState(buscaCliente);
    if (buscaClienteAnterior !== buscaCliente) {
        setBuscaClienteAnterior(buscaCliente);
        if (!buscaCliente || buscaCliente.length < 1) setClientes([]);
    }

    useEffect(() => {
        if (!buscaCliente || buscaCliente.length < 1) return;
        // A consulta mora em lib/clientes/busca.js: o novo modal de O.S. busca
        // pelo mesmo caminho. Telefone com hífen ("4457-6742") é busca por
        // telefone — o teste antigo era !isNaN(), que caía na busca por nome.
        const timeout = setTimeout(async () => {
            setClientes(await buscarClientes(buscaCliente));
        }, 300);
        return () => clearTimeout(timeout);
    }, [buscaCliente]);

    // Dispara ao abrir o modal pra EDITAR uma OS existente (nunca numa OS nova —
    // sem id ainda, não entra no lote). Usa o cliente_id como veio do banco
    // (pedidoEmEdicao), não o que está sendo digitado em novoPedido, pra não
    // refazer a busca a cada tecla.
    useEffect(() => {
        const promise = (modalAberto && pedidoEmEdicao)
            ? buscarOutrasOSAbertasDoCliente(pedidoEmEdicao.id, pedidoEmEdicao.cliente_id)
            : Promise.resolve([]);
        promise.then(setOutrasOSAbertas);
    }, [modalAberto, pedidoEmEdicao?.id]);

    // Busca (e refaz ao voltar pra aba ou após qualquer gravação que mexa em
    // pagamentos/status, via triggerRealtime) só quando a aba Contas a Receber
    // está mesmo aberta — evita consulta desnecessária em toda troca de tela.
    // A rota entra junto: a aba escolhida continua guardada depois que a
    // pessoa sai do Financeiro, e a busca seguia refeita a cada O.S. salva.
    useEffect(() => {
        const buscando = !telasNovas && pathname === '/financeiro' && abaFinanceiro === 'contas_receber';
        if (buscando) setCarregandoContasReceber(true);
        const promise = buscando ? buscarPedidosComSaldoDevedor() : Promise.resolve([]);
        promise.then((lista) => { setPedidosSaldoDevedor(lista); setCarregandoContasReceber(false); });
    }, [telasNovas, pathname, abaFinanceiro, triggerRealtime]);

    // Mesmo raciocínio de buscarPedidosComSaldoDevedor: só dispara quando a
    // aba Boletos está aberta.
    useEffect(() => {
        const buscando = !telasNovas && pathname === '/financeiro' && abaFinanceiro === 'boletos';
        if (buscando) setCarregandoBoletos(true);
        const promise = buscando ? buscarPedidosComBoleto() : Promise.resolve([]);
        promise.then((lista) => { setPedidosBoleto(lista); setCarregandoBoletos(false); });
    }, [telasNovas, pathname, abaFinanceiro, triggerRealtime]);

    useEffect(() => {
        if (pathname !== '/cadastros' || abaCadastros !== 'clientes' || !usuario || telasNovas) return;

        // A letra também passa pela coluna normalizada ("Ângela" cai no A), e a
        // busca segue o critério do modal de O.S. (lib/clientes/busca.js).
        async function fetchClientesCadastrados() {
            const { lista, total, erro } = await buscarCadastroClientes({
                busca: buscaCadClientes, letra: letraFiltroCliente, pagina: paginaClientes, porPagina: itensPorPagina,
            });
            if (!erro) {
                setClientesCadastrados(lista);
                if (total !== null) setTotalClientesCad(total);
            }
            setClientesCadCarregados(true);
        }
        
        const timeout = setTimeout(fetchClientesCadastrados, 300);
        return () => clearTimeout(timeout);
    }, [usuario, telasNovas, pathname, abaCadastros, paginaClientes, buscaCadClientes, letraFiltroCliente, triggerRealtime]);


    // Quem dá baixa assume a O.S.: ao passar para Finalizado, o responsável vira
    // o usuário logado. É a pergunta que se faz depois ("quem fechou esta nota?")
    // e não havia onde ler — criado_por guarda quem abriu, não quem fechou.
    //
    // Só age na transição para Finalizado. Regravar uma O.S. já finalizada não
    // reescreve o nome, senão o último a abrir a nota levaria o crédito de quem
    // de fato a fechou.
    const marcaDeQuemFinalizou = (statusNovo, statusAnterior) =>
        (statusNovo === 'Finalizado' && statusAnterior !== 'Finalizado' && usuario?.nome)
            ? { responsavel: usuario.nome }
            : null;

    async function atualizarCampoInline(id, campo, valor) {
        let payload = { [campo]: valor };
        if (campo === 'status' && valor === 'Concluído') {
            payload.prazo = obterDataAtual();
        }
        if (campo === 'status' && valor === 'Retirada') {
            const pedidoAtual = pedidos.find(p => p.id === id);
            if (!pedidoAtual || pedidoAtual.status !== 'Retirada') {
                payload.data_retirada = obterDataAtual();
            }
        }
        if (campo === 'status' && valor === 'Cancelado') {
            payload.cancelado_em = new Date().toISOString();
        }
        if (campo === 'status') {
            // A O.S. pode estar só na lista do Histórico: `pedidos` guarda as ativas.
            const anterior = pedidos.find(p => p.id === id) || pedidosHistorico.find(p => p.id === id);
            Object.assign(payload, marcaDeQuemFinalizou(valor, anterior?.status));
        }

        aplicarNasListasDePedidos(id, p => ({ ...p, ...payload }));
        // pedidosBoleto é uma busca separada (ver buscarPedidosComBoleto) que não
        // reflete mudanças em `pedidos` automaticamente; sincroniza aqui também
        // (no-op quando o id não está nessa lista, ex: Prazo/CNPJ/Número editados
        // na tela de Boletos).
        setPedidosBoleto(prev => prev.map(p => p.id === id ? { ...p, ...payload } : p));

        const { error } = await supabase.from('pedidos').update(payload).eq('id', id);
        if (error) {
            avisar('Erro ao atualizar: ' + error.message, 'erro');
            carregarDados();
        }
    }

    // Alterna o campo concluido de um item específico direto em pedido_itens
    // (usado pelo checklist de produção — ItensChecklist.jsx). Update de uma
    // linha só, sem reserializar o carrinho inteiro nem pedidos.servico — o
    // que eliminava o bug antigo de esquecer [ITENS_JSON] ao reserializar por
    // aqui. pedidos.servico fica levemente desatualizado nesse campo
    // especificamente até a OS ser reaberta e salva de novo pelo modal.
    async function atualizarItemConcluido(pedidoId, itemId, concluido) {
        aplicarNasListasDePedidos(pedidoId, p => ({
            ...p,
            pedido_itens: (p.pedido_itens || []).map(i => i.id === itemId ? { ...i, concluido } : i),
        }));
        const { error } = await supabase.from('pedido_itens').update({ concluido }).eq('id', itemId);
        if (error) {
            avisar('Erro ao atualizar item: ' + error.message, 'erro');
            carregarDados();
        }
    }

    // Aplica `patch` ao pagamento "Boleto" da OS. Usado tanto para marcar como
    // concluído quanto para editar o valor do boleto direto na tabela de
    // Boletos — os únicos dois campos do pagamento que essa tela manipula, e
    // os únicos que continuam vinculados/visíveis no modal da O.S.
    // Grava só em pedido_pagamentos: desde o fim do espelho em pedidos.servico,
    // essa é a única fonte de pagamentos.
    async function atualizarPagamentoBoleto(pedido, patch) {
        if (!pedido) return;

        const patchCentavos = { ...patch };
        if ('valor' in patch) { patchCentavos.valor_centavos = paraCentavos(patch.valor); delete patchCentavos.valor; }

        aplicarNasListasDePedidos(pedido.id, p => ({
            ...p,
            pedido_pagamentos: (p.pedido_pagamentos || []).map(pg => pg.forma === 'Boleto' ? { ...pg, ...patchCentavos } : pg),
        }));
        setPedidosBoleto(prev => prev.map(p => p.id === pedido.id ? { ...p, boleto: { ...p.boleto, ...patch } } : p));

        const { error } = await supabase.from('pedido_pagamentos').update(patchCentavos).eq('pedido_id', pedido.id).eq('forma', 'Boleto');
        if (error) {
            avisar('Erro ao atualizar boleto: ' + error.message, 'erro');
            carregarDados();
        }
    }

    // Ao concluir, a linha não sai mais da tabela de Boletos — só muda de
    // Situação para "Pago" e grava a data do clique como data do pagamento
    // (mesma data exibida no modal da O.S.).
    async function concluirBoletoContasReceber(pedido) {
        await atualizarPagamentoBoleto(pedido, { boleto_concluido: true, data: obterDataAtual() });
    }

    // carregarDados() só traz as O.S. abertas; um boleto de uma OS antiga (ou
    // já Finalizada — boleto pago costuma levar a Finalizado) não pode ficar de
    // fora só porque já foi pago. Busca dedicada, sem filtro de data, incluindo
    // Finalizado de propósito.
    //
    // Só as O.S. que têm boleto: o apelido `tem_boleto` (pedido_pagamentos
    // !inner) filtra no banco, e pedido_pagamentos continua vindo inteiro.
    // Antes vinham todas as O.S. não canceladas para filtrar aqui — 1,5 MB a
    // cada abertura —, e o limite de 1.000 linhas do Supabase cortava as mais
    // novas: um boleto recente simplesmente não aparecia na tela.
    async function buscarPedidosComBoleto() {
        const { data, error } = await supabase.from('pedidos')
            .select('*, pedido_itens(*), pedido_pagamentos(*), tem_boleto:pedido_pagamentos!inner(id)')
            .eq('tem_boleto.forma', 'Boleto')
            .not('status', 'in', '("Abandonado","Cancelado")') .order('id', { ascending: true });
        if (error) { console.error('Erro ao buscar boletos:', error); return []; }

        return (data || [])
            .map(p => {
                // O apelido só serviu de filtro; não segue com a linha.
                delete p.tem_boleto;
                const pg = (p.pedido_pagamentos || []).find(pag => pag.forma === 'Boleto');
                // BoletoRow.jsx espera boleto.valor como string formatada (mesmo
                // padrão do antigo pagamento parseado do texto).
                const boleto = pg ? { ...pg, valor: formatarMoeda(String(pg.valor_centavos)) } : null;
                return boleto ? { ...p, boleto } : null;
            })
            .filter(Boolean);
    }

    // Busca outras OS's do mesmo cliente com saldo devedor. Não usa o array
    // `pedidos` em memória: carregarDados() só traz as em produção e as
    // concluídas desde janeiro do ano anterior — uma "Concluído" antiga e ainda
    // não paga fica de fora. Precisa de consulta própria, sem esse filtro de data.
    // Só casa por cliente_id. Sem vínculo, a OS não se agrupa com ninguém — é venda
    // de balcão (legítimo) ou vínculo ainda não feito. Casar por nome somava o saldo
    // de homônimos e oferecia quitar a OS de um cliente com o pagamento de outro,
    // que é justamente o risco que o cliente_id existe pra eliminar.
    async function buscarOutrasOSAbertasDoCliente(pedidoAtualId, clienteId) {
        if (!clienteId) return [];

        const { data, error } = await supabase.from('pedidos').select('*, pedido_pagamentos(*)') .not('status', 'in', '("Abandonado","Cancelado","Finalizado")') .neq('id', pedidoAtualId) .eq('cliente_id', clienteId) .order('id', { ascending: true });
        if (error) { console.error('Erro ao buscar outras OS do cliente:', error); return []; }

        return (data || [])
            .map(p => {
                const totalPago = (p.pedido_pagamentos || []).reduce((acc, pag) => acc + valorPagamentoComSinalCentavos(pag), 0);
                return { ...p, saldo: centavosParaReais(p.valor_total) - totalPago };
            })
            .filter(p => p.saldo > 0.001);
    }

    // Busca TODAS as OS's com saldo devedor (qualquer forma de pagamento, ou
    // nenhuma ainda), pra a tela Financeiro > Contas a Receber. Mesmo motivo de
    // buscarOutrasOSAbertasDoCliente pra não usar o array `pedidos` em memória:
    // carregarDados() só traz as em produção e as concluídas recentes, e um
    // "Concluído" antigo ainda não pago não pode sumir de um relatório de
    // contas a receber.
    async function buscarPedidosComSaldoDevedor() {
        const { data, error } = await supabase.from('pedidos').select('*, pedido_itens(*), pedido_pagamentos(*)') .not('status', 'in', '("Abandonado","Cancelado","Finalizado")') .order('id', { ascending: true });
        if (error) { console.error('Erro ao buscar contas a receber:', error); return []; }

        return (data || [])
            .map(p => {
                const totalPago = (p.pedido_pagamentos || []).reduce((acc, pag) => acc + valorPagamentoComSinalCentavos(pag), 0);
                const totalReais = centavosParaReais(p.valor_total);
                return { ...p, totalPago, totalReais, saldo: totalReais - totalPago };
            })
            .filter(p => p.saldo > 0.001);
    }

    // Pagamento em lote: um pagamento só (um Pix de R$ 75,00) dividido entre
    // várias O.S. Cada O.S. ganha a sua parte em pedido_pagamentos, todas com o
    // mesmo lote_id — é ele que deixa as telas mostrarem que as partes são um
    // pagamento só (lib/pedidos/lotes.js).
    //
    // `alocacoes` são as OUTRAS O.S. ([{ pedido, valorAlocado }]); `atual` é a
    // parte da O.S. aberta no modal ({ pedidoId, valorAlocado }).
    //
    // TUDO DE UMA VEZ
    // As partes entram juntas, pela função do banco (registrar_pagamento_lote,
    // em supabase/pagamento_lote_migration.sql): ou o pagamento inteiro grava,
    // ou nada muda. A parte da O.S. aberta vai junto; o modal a põe na lista
    // com o mesmo lote e salva a O.S. em seguida, e como salvar troca os
    // pagamentos da O.S. pelos da lista, ela não entra duas vezes.
    //
    // O LOTE SÓ PAGA, NÃO DÁ BAIXA
    // O status de cada O.S. fica como estava: quitar não é o mesmo que baixar.
    // Uma O.S. concluída e paga continua em "À dar baixa", e quem baixa é o
    // Financeiro, pelo Finalizar — igual a um pagamento comum, que também não
    // mexe no status. (Antes o lote finalizava sozinho a O.S. que ficava quitada.)
    //
    // Sem a função no banco (a migração ainda não rodou), cai no caminho de
    // antes: uma O.S. por vez, e a parte da aberta só ao salvar.
    async function registrarPagamentoLoteOutrasOS(loteId, metadados, alocacoes, atual = null) {
        const partes = alocacoes.map(a => ({ pedido_id: a.pedido.id, valor_centavos: paraCentavos(a.valorAlocado) }));
        if (atual?.pedidoId && paraCentavos(atual.valorAlocado) > 0) partes.push({ pedido_id: atual.pedidoId, valor_centavos: paraCentavos(atual.valorAlocado) });

        const r = await gravarPagamentoLote(loteId, metadados, partes);
        if (r.semFuncao) return registrarLoteUmaPorVez(loteId, metadados, alocacoes);
        if (r.erro) {
            avisar(`O pagamento em lote não foi gravado em nenhuma O.S.: ${r.erro.message || 'erro desconhecido'}.`, 'erro');
            return { sucesso: false };
        }

        for (const { pedido } of alocacoes) {
            const novas = r.linhas.filter(l => l.pedido_id === pedido.id);
            // O que a lista já tem da O.S. (os itens, por exemplo) fica como está.
            aplicarNasListasDePedidos(pedido.id, p => ({ ...p, pedido_pagamentos: [...(p.pedido_pagamentos || pedido.pedido_pagamentos || []), ...novas] }));
        }
        setTriggerRealtime(prev => prev + 1);
        return { sucesso: true };
    }

    // O caminho de antes da função do banco: uma O.S. por vez. Se alguma falhar
    // no meio, para e avisa quais já foram gravadas, para conferência manual.
    async function registrarLoteUmaPorVez(loteId, metadados, alocacoes) {
        const concluidos = [];
        for (const { pedido, valorAlocado } of alocacoes) {
            const pagamentosDb = pedido.pedido_pagamentos || [];

            const linhaPagamento = {
                pedido_id: pedido.id, ordem: pagamentosDb.length, forma: metadados.forma || 'Indefinido',
                valor_centavos: paraCentavos(valorAlocado), parcelas: metadados.parcelas ?? null,
                instituicao: metadados.instituicao || null, bandeira: metadados.bandeira || null,
                data: metadados.data || null, vencimento_boleto: metadados.vencimento_boleto || null,
                boleto_concluido: metadados.boleto_concluido ?? null, lote_id: loteId,
            };

            const { data: pagamentoInserido, error: errorPagamento } = await supabase.from('pedido_pagamentos').insert([linhaPagamento]).select();
            if (errorPagamento) {
                const jaGravadas = concluidos.length > 0 ? ` Já gravado em: ${concluidos.map(c => '#' + c.id).join(', ')}.` : '';
                avisar(`Pagamento em lote interrompido na OS #${pedido.id}: ${errorPagamento.message || 'erro desconhecido'}.${jaGravadas}`, 'erro');
                carregarDados();
                return { sucesso: false };
            }
            concluidos.push({ ...pedido, pedido_pagamentos: [...pagamentosDb, ...(pagamentoInserido || [])] });
        }
        if (concluidos.length > 0) {
            concluidos.forEach(c => aplicarNasListasDePedidos(c.id, () => c));
            setTriggerRealtime(prev => prev + 1);
        }
        return { sucesso: true };
    }

    // Desfaz um pagamento em lote nas OUTRAS O.S. (a parte da O.S. aberta sai
    // pelo próprio modal, ao salvar). Só é oferecido quando nenhuma das outras
    // está baixada: uma O.S. finalizada que voltasse a dever não aparece em
    // Contas a receber — essa se corrige abrindo a própria O.S.
    async function removerPagamentoLote(loteId, pedidoAtualId) {
        const r = await removerPartesDoLote(loteId, pedidoAtualId);
        if (r.erro) {
            avisar(`Não foi possível remover o pagamento das outras O.S.: ${r.erro.message || 'erro desconhecido'}.`, 'erro');
            return { sucesso: false };
        }
        const porPedido = new Map();
        r.removidas.forEach(l => porPedido.set(l.pedido_id, [...(porPedido.get(l.pedido_id) || []), l.id]));
        porPedido.forEach((ids, pedidoId) => aplicarNasListasDePedidos(pedidoId, p => ({
            ...p, pedido_pagamentos: (p.pedido_pagamentos || []).filter(pg => !ids.includes(pg.id)),
        })));
        setTriggerRealtime(prev => prev + 1);
        return { sucesso: true, pedidos: [...porPedido.keys()] };
    }

    function fecharModalOS() {
        setModalAberto(false);
        setPedidoEmEdicao(null);
        setIdOrcamentoOrigem(null);
        setBuscaCliente('');
        setClienteSelecionadoInfo(null);
        setBuscaProduto('');
        setItensPedido([]); 
        setPagamentosPedido([]);
        setNovoPagamento({ valor: '', forma: 'PIX', parcelas: 1, instituicao: 'Itaú', data: obterDataAtual() });
        setItemAtual({ nome: '', descricao: '', valor: '', desconto: '', local_producao: 'Berlim', id_produto: null });
        setNovoPedido({
            cliente: '', cliente_id: null, servico: '', valor_total: '',
            status: 'Produzir', data_pedido: obterDataAtual(),
            prazo: '', prazo_hora: '', responsavel: '', local_producao: 'Berlim', aprovado: false,
            entrega: false
        });
        setOutrasOSAbertas([]);
    }

    // Recarrega SEMPRE a O.S. antes de abrir o modal, em vez de confiar na linha
    // que a tela clicada tinha em mãos. Duas razões, e a segunda só ficou clara
    // depois de a primeira ser corrigida:
    //
    //   1. projeção parcial — o Histórico chegou a trazer só nome/ordem dos itens;
    //   2. projeção velha — pedidosHistorico não é atualizado por salvarOS, então
    //      reabrir uma O.S. recém-salva pela aba de Baixa devolvia a versão
    //      anterior. Gravar de novo por cima desfazia o que tinha acabado de ser
    //      salvo.
    //
    // Testar a forma do objeto resolvia (1) e não enxergava (2): o registro velho
    // é completo, só não é o atual. Uma consulta por chave primária ao abrir um
    // modal é barata perto de gravar em cima de dado defasado — mesmo raciocínio
    // do imprimirOS.
    async function abrirEdicao(pedido) {
        const { data } = await supabase.from('pedidos')
            .select('*, pedido_itens(*), pedido_pagamentos(*)')
            .eq('id', pedido.id).maybeSingle();
        if (!data) {
            avisar('Não foi possível carregar esta O.S. Tente novamente.', 'erro');
            return;
        }
        pedido = data;
        setPedidoEmEdicao(pedido);
        setBuscaCliente(pedido.cliente);
        // Busca o cliente vinculado pela chave primária. Não dá pra tirar isso da
        // lista de busca por nome: ela é limitada a 15 resultados, e com dezenas
        // de homônimos (há 12 clientes chamados só "Vanessa") o cliente da OS
        // costuma ficar de fora — aí a tela caía no primeiro nome igual e exibia
        // o telefone de outra pessoa.
        setClienteSelecionadoInfo(null);
        if (pedido.cliente_id) {
            clienteInfoPedidoRef.current = pedido.id;
            supabase.from('clientes').select('id, telefone').eq('id', pedido.cliente_id).single()
                .then(({ data }) => {
                    // Ignora a resposta se o usuário já abriu outra OS nesse meio tempo.
                    if (data && clienteInfoPedidoRef.current === pedido.id) {
                        setClienteSelecionadoInfo({ id: data.id, telefone: data.telefone });
                    }
                });
        }
        setItensPedido(itensDoPedido(pedido));
        const pagamentosRecuperados = pagamentosDoPedido(pedido);
        setPagamentosPedido(pagamentosRecuperados);

        const totalPago = pagamentosRecuperados.reduce((acc, p) => acc + valorPagamentoComSinal(p), 0);
        const totalOSStr = centavosParaReais(pedido.valor_total);
        const saldoRestante = totalOSStr - totalPago;
        
        setNovoPagamento({
            valor: saldoRestante > 0 ? formatarMoeda((saldoRestante * 100).toFixed(0).toString()) : '',
            forma: 'PIX', parcelas: 1, instituicao: 'Itaú', data: obterDataAtual()
        });
        setNovoPedido({
            cliente: pedido.cliente,
            cliente_id: pedido.cliente_id || null,
            servico: observacoesDoPedido(pedido),
            status: pedido.status,
            valor_total: formatarMoeda(Math.round(pedido.valor_total).toString()),
            data_pedido: pedido.data_pedido || null,
            prazo: pedido.prazo || null,
            // O Postgres devolve "14:00:00"; o campo trabalha com "14:00".
            prazo_hora: pedido.prazo_hora ? pedido.prazo_hora.slice(0, 5) : '',
            responsavel: pedido.responsavel || '',
            local_producao: pedido.local_producao || 'Berlim',
            aprovado: pedido.aprovado || false,
            entrega: pedido.entrega || false
        });
        setModalAberto(true);
    }

    function abrirEdicaoProduto(produto) {
        setNovoProduto({ id: produto.id, nome: produto.nome, texto_padrao: produto.texto_padrao, preco_base: formatarMoeda(Math.round(produto.preco_base).toString()) });
        setModalProdutoAberto(true);
    }

    function abrirEdicaoCliente(cliente) {
        // rotuloAntes: para saber, ao salvar, se o nome que as O.S. mostram mudou.
        // empresaAntes: com empresa no cadastro, a coluna existe e pode ser limpa.
        setNovoCliente({ id: cliente.id, nome: cliente.nome, empresa: cliente.empresa || '', telefone: cliente.telefone, email: cliente.email, observacoes: cliente.observacoes, cliente_problema: cliente.cliente_problema || false, rotuloAntes: rotuloCliente(cliente), empresaAntes: cliente.empresa || '' });
        setModalClienteAberto(true);
    }

    function abrirEdicaoUsuario(usr) {
        setNovoUsuario({ id: usr.id, nome: usr.nome, email: '', senha: '', nivel: usr.nivel, telas: usr.telas ?? null });
        setModalUsuarioAberto(true);
    }

    // Grava um usuário pela rota /api/usuarios (que confere no servidor se quem
    // chama é Administrador) e devolve { ok, registro, erro, aviso }. O modal
    // de hoje e o do protótipo de Cadastros passam por aqui.
    async function gravarUsuario(u) {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) return { ok: false, erro: 'Sessão expirada, faça login novamente.' };

        const payload = u.id
            ? { id: u.id, nome: u.nome, nivel: u.nivel, telas: u.telas, novaSenha: u.senha || undefined }
            : { email: u.email, senha: u.senha, nome: u.nome, nivel: u.nivel, telas: u.telas };
        let resposta, resultado;
        try {
            resposta = await fetch('/api/usuarios', {
                method: u.id ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
                body: JSON.stringify(payload),
            });
            resultado = await resposta.json();
        } catch (erro) {
            return { ok: false, erro: erro?.message || 'Sem resposta do servidor.' };
        }
        if (!resposta.ok) return { ok: false, erro: resultado?.error || 'erro desconhecido' };

        if (u.id) {
            setUsuariosSistema(prev => prev.map(x => x.id === resultado.perfil.id ? resultado.perfil : x).sort(porEquipe));
            // Editar o próprio perfil (o caso comum: o administrador mexendo nas
            // próprias telas) precisa refletir na sessão sem esperar o evento de
            // tempo real, que não chega para quem fez a mudança em algumas rotas.
            if (resultado.perfil.id === usuario?.id) setUsuario(prev => ({ ...prev, ...resultado.perfil }));
        } else {
            setUsuariosSistema(prev => [...prev.filter(x => x.id !== resultado.perfil.id), resultado.perfil].sort(porEquipe));
        }
        // A rota grava o que dá e devolve o que faltou — hoje, a migração das
        // telas ainda não rodada no Supabase.
        return { ok: true, registro: resultado.perfil, aviso: resultado.aviso || null };
    }
    async function salvarUsuario(e) {
        e.preventDefault();
        const r = await gravarUsuario(novoUsuario);
        if (!r.ok) { avisar('Falha ao salvar usuário: ' + r.erro, 'erro'); return; }
        if (r.aviso) avisar(r.aviso, 'erro');
        setModalUsuarioAberto(false);
    }

    function adicionarItemAoCarrinho() {
        if (!itemAtual.descricao || !itemAtual.valor) return;
        const pctDesconto = parseFloat(itemAtual.desconto) || 0;
        const numOriginal = parseValorMoeda(itemAtual.valor);
        const valorFinalCalculadoNum = numOriginal * (1 - pctDesconto / 100);
        const valorFinalCalculadoStr = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(valorFinalCalculadoNum);
        
        const novoItemEmpacotado = { 
            ...itemAtual, valor_original: itemAtual.valor, valor: valorFinalCalculadoStr, id_temp: Math.random() + Date.now() 
        };

        const novosItens = [...itensPedido, novoItemEmpacotado];
        setItensPedido(novosItens); 
        
        let totalGeralOS = 0;
        novosItens.forEach(i => { totalGeralOS += parseValorMoeda(i.valor); });
        setNovoPedido({...novoPedido, valor_total: formatarMoeda((totalGeralOS * 100).toFixed(0).toString())});
        
        setItemAtual({ nome: '', descricao: '', valor: '', desconto: '', local_producao: 'Berlim', id_produto: null });
        setBuscaProduto('');
    }

    function removerItemDoCarrinho(id_temp) {
        const novosItens = itensPedido.filter(i => i.id_temp !== id_temp);
        setItensPedido(novosItens);
        let totalGeralOS = 0;
        novosItens.forEach(i => { totalGeralOS += parseValorMoeda(i.valor); });
        setNovoPedido({...novoPedido, valor_total: formatarMoeda((totalGeralOS * 100).toFixed(0).toString())});
    }

    function salvarEdicaoItemCarrinho(id_temp) {
        if (!itemAtual.descricao || !itemAtual.valor) return;
        const pctDesconto = parseFloat(itemAtual.desconto) || 0;
        const numOriginal = parseValorMoeda(itemAtual.valor);
        const valorFinalCalculadoNum = numOriginal * (1 - pctDesconto / 100);
        const valorFinalCalculadoStr = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(valorFinalCalculadoNum);

        const itemAtualizado = { ...itemAtual, valor_original: itemAtual.valor, valor: valorFinalCalculadoStr, id_temp };

        const novosItens = itensPedido.map(i => i.id_temp === id_temp ? itemAtualizado : i);
        setItensPedido(novosItens);

        let totalGeralOS = 0;
        novosItens.forEach(i => { totalGeralOS += parseValorMoeda(i.valor); });
        setNovoPedido({...novoPedido, valor_total: formatarMoeda((totalGeralOS * 100).toFixed(0).toString())});

        setItemAtual({ nome: '', descricao: '', valor: '', desconto: '', local_producao: 'Berlim', id_produto: null });
        setBuscaProduto('');
    }

    // Gravação transacional das linhas filhas: a conversão do carrinho e as
    // chamadas ao banco vivem em lib/pedidos/gravacao.js. Aqui fica só a
    // decisão de UI — devolve null quando NADA foi gravado, para o chamador não
    // anunciar um sucesso que não houve.
    async function salvarItensPagamentosDoPedido(pedidoId, itens, pagamentos) {
        const { pedido_itens, pedido_pagamentos, erro } = await gravarItensPagamentos(pedidoId, itens, pagamentos);
        if (erro) {
            console.error('Erro ao gravar itens/pagamentos da OS:', erro);
            avisar('Não foi possível gravar os itens e pagamentos: ' + erro.message + '\n\nNada foi alterado — os itens anteriores continuam salvos. Tente novamente.', 'erro');
            return null;
        }
        return { pedido_itens, pedido_pagamentos };
    }

    async function salvarOS(e, querImprimir = false, statusForcado = null) {
        if (e) e.preventDefault();

        // Nome digitado sem escolher ninguém no autocomplete: ou é venda de balcão
        // (legítimo — cliente_id fica null de propósito) ou o atendente esqueceu de
        // selecionar. Só quem está cadastrando sabe qual dos dois, então pergunta
        // antes de gravar. Campo vazio NÃO pergunta: aí a venda avulsa é inequívoca,
        // e um diálogo em toda venda de balcão vira reflexo de clicar "Confirmar" —
        // aí ele deixa de funcionar justamente no caso ambíguo, que é o que importa.
        // Vem antes do setSalvandoOS(true): cancelar aqui não pode deixar o botão
        // preso em "salvando".
        if (novoPedido.cliente?.trim() && !novoPedido.cliente_id) {
            const querSalvarAvulsa = await confirmar(
                'Nenhum cliente do cadastro foi selecionado para esta OS.\n\n' +
                'Salvar como venda avulsa (Balcão)? O nome digitado continua na OS como referência, ' +
                'mas ela não entra na consolidação de pagamentos nem no ranking desse cliente.\n\n' +
                'Para vincular, cancele e escolha o cliente na lista.'
            );
            if (!querSalvarAvulsa) return;
        }

        setSalvandoOS(true);
        const r = await gravarOS({
            antes: pedidoEmEdicao,
            campos: { ...novoPedido, status: statusForcado || novoPedido.status, valor_total: paraCentavos(novoPedido.valor_total) },
            itens: itensPedido,
            pagamentos: pagamentosPedido,
            idOrcamentoOrigem,
        });
        if (r.semItens) {
            // A O.S. nova já existe no banco, sem itens. Passa a ser uma edição:
            // sem isso, "Salvar" de novo criaria uma segunda O.S. em vez de
            // completar esta. Numa edição o modal só fica aberto para nova
            // tentativa, em vez de fechar anunciando um sucesso que não houve.
            if (!pedidoEmEdicao) setPedidoEmEdicao(r.pedido);
        } else if (r.pedido || r.recarregou) {
            fecharModalOS();
            if (querImprimir) {
                if (r.pedido) imprimirOS(r.pedido);
                else avisar('Pedido atualizado com sucesso! Para evitar lentidão, inicie a impressão manualmente através do Histórico.', 'sucesso');
            }
        }
        setSalvandoOS(false);
    }

    // Grava uma O.S. inteira — cabeçalho, itens e pagamentos — com as regras de
    // sempre: as datas que mudam com o status, quem finalizou, o horário limite,
    // o nº novo e o orçamento de origem. É o miolo do salvarOS, separado do
    // estado do modal para o novo modal de O.S. (NovaOSPorCima) gravar pelo
    // mesmo caminho.
    //
    //   antes       a O.S. como está no banco (null numa O.S. nova)
    //   campos      cliente, cliente_id, servico, status, valor_total (centavos),
    //               data_pedido, prazo, prazo_hora, responsavel, aprovado, entrega
    //   itens, pagamentos   no formato do carrinho (lib/pedidos/gravacao.js)
    //
    // Devolve { pedido } quando tudo gravou; { pedido, semItens: true } quando o
    // cabeçalho gravou e os itens não; { pedido?, recarregou: true } quando o
    // banco gravou sem devolver a linha; {} quando nada gravou. Os erros já
    // foram avisados na tela.
    async function gravarOS({ antes, campos, itens, pagamentos, idOrcamentoOrigem: orcamentoDeOrigem = null }) {
        const statusFinal = campos.status;
        // Os locais da O.S. saem dos itens.
        const locaisOS = [...new Set(itens.map(i => i.local_producao || 'Berlim'))].join(', ');

        const payload = {
            cliente: campos.cliente,
            cliente_id: campos.cliente_id || null,
            // Só as observações, em texto puro: itens e pagamentos são gravados
            // em pedido_itens/pedido_pagamentos por salvarItensPagamentosDoPedido.
            servico: campos.servico || '',
            status: statusFinal,
            valor_total: campos.valor_total,
            data_pedido: campos.data_pedido || null,
            prazo: campos.prazo || null,
            responsavel: campos.responsavel,
            local_producao: locaisOS,
            aprovado: campos.aprovado,
            entrega: campos.entrega
        };

        if (statusFinal === 'Concluído' && (!antes || antes.status !== 'Concluído')) {
            payload.prazo = obterDataAtual();
        }
        if (statusFinal === 'Retirada' && (!antes || antes.status !== 'Retirada')) {
            payload.data_retirada = obterDataAtual();
        }
        if (statusFinal === 'Cancelado' && (!antes || antes.status !== 'Cancelado')) {
            payload.cancelado_em = new Date().toISOString();
        }
        Object.assign(payload, marcaDeQuemFinalizou(statusFinal, antes?.status));
        // Horário limite: sem data não há hora. Só entra no payload quando há
        // hora ou quando a O.S. já tem a coluna (para poder apagá-la) — assim
        // uma O.S. comum continua gravando mesmo antes da migração rodar.
        const prazoHora = payload.prazo && campos.prazo_hora ? campos.prazo_hora : null;
        if (prazoHora || (antes && 'prazo_hora' in antes)) payload.prazo_hora = prazoHora;

        // O orçamento que virou esta O.S. só é apagado quando ela está completa.
        const apagarOrcamentoDeOrigem = () => {
            if (!orcamentoDeOrigem) return;
            supabase.from('orcamentos_formalizados').delete().eq('id', orcamentoDeOrigem).then(({ error }) => {
                if (!error) setOrcamentosFormalizados(prev => prev.filter(o => o.id !== orcamentoDeOrigem));
            });
        };

        if (antes) {
            const { data, error } = await supabase.from('pedidos').update(payload).eq('id', antes.id).select();
            if (error) {
                avisar('Erro ao atualizar OS: ' + error.message, 'erro');
                return {};
            }
            if (data && data.length > 0) {
                const itensPagamentos = await salvarItensPagamentosDoPedido(data[0].id, itens, pagamentos);
                if (itensPagamentos) {
                    const pedido = { ...data[0], ...itensPagamentos };
                    aplicarNasListasDePedidos(pedido.id, () => pedido);
                    return { pedido };
                }
                // O cabeçalho gravou, os itens não — e, sendo transacional, não
                // foram tocados. Reflete só o cabeçalho (o espalhamento preserva
                // as linhas filhas em memória).
                aplicarNasListasDePedidos(data[0].id, p => ({ ...p, ...data[0] }));
                return { pedido: data[0], semItens: true };
            }
            // Resposta vazia: grava as linhas filhas e puxa as informações limpas.
            const itensPagamentos = await salvarItensPagamentosDoPedido(antes.id, itens, pagamentos);
            if (!itensPagamentos) return {};
            carregarDados();
            return { pedido: { ...antes, ...payload }, recarregou: true };
        }

        const { data: ultimoPedido } = await supabase.from('pedidos').select('id').order('id', { ascending: false }).limit(1);
        const idBase = ultimoPedido && ultimoPedido.length > 0 ? ultimoPedido[0].id : (pedidos.length > 0 ? Math.max(...pedidos.map(p => p.id)) : 0);
        let novoId = Math.max(idBase, NUMERO_INICIAL_PEDIDO - 1) + 1;
        payload.criado_por = usuario?.nome || 'Desconhecido';

        let data, error;
        for (let tentativa = 0; tentativa < 5; tentativa++) {
            payload.id = novoId;
            ({ data, error } = await supabase.from('pedidos').insert([payload]).select());
            if (!error || error.code !== '23505') break;
            novoId += 1; // ID já usado por outra O.S. criada nesse meio tempo; tenta o próximo.
        }

        if (error) {
            avisar('Erro ao salvar OS: ' + error.message, 'erro');
            return {};
        }
        if (data && data.length > 0) {
            const itensPagamentos = await salvarItensPagamentosDoPedido(data[0].id, itens, pagamentos);
            if (itensPagamentos) {
                const pedido = { ...data[0], ...itensPagamentos };
                setPedidos(prev => [pedido, ...prev]);
                apagarOrcamentoDeOrigem();
                return { pedido };
            }
            // A O.S. já existe no banco, sem itens: quem chamou passa a tratá-la
            // como edição.
            const criada = { ...data[0], pedido_itens: [], pedido_pagamentos: [] };
            setPedidos(prev => [criada, ...prev]);
            return { pedido: criada, semItens: true };
        }
        // Resposta vazia: grava as linhas filhas e puxa as informações limpas.
        const itensPagamentos = await salvarItensPagamentosDoPedido(novoId, itens, pagamentos);
        if (!itensPagamentos) return {};
        apagarOrcamentoDeOrigem();
        carregarDados();
        return { recarregou: true };
    }

    // Duplica uma O.S. como um pedido novo e independente: mesmo cliente/serviço/
    // valor/responsável/local, mas sem os pagamentos já lançados e reiniciando o
    // fluxo (status inicial, sem prazo, arte/entrega não aprovadas ainda).
    async function duplicarOS(pedido) {
        const { data: ultimoPedido } = await supabase.from('pedidos').select('id').order('id', { ascending: false }).limit(1);
        const idBase = ultimoPedido && ultimoPedido.length > 0 ? ultimoPedido[0].id : (pedidos.length > 0 ? Math.max(...pedidos.map(p => p.id)) : 0);
        let novoId = Math.max(idBase, NUMERO_INICIAL_PEDIDO - 1) + 1;
        const payload = {
            cliente: pedido.cliente,
            cliente_id: pedido.cliente_id || null,
            // Leva as observações; os itens são clonados logo abaixo e os
            // pagamentos ficam de fora de propósito (é uma OS nova, ainda não paga).
            servico: observacoesDoPedido(pedido),
            status: 'Aguardando Pagamento',
            valor_total: pedido.valor_total,
            data_pedido: obterDataAtual(),
            prazo: null,
            responsavel: pedido.responsavel,
            local_producao: pedido.local_producao,
            aprovado: false,
            entrega: false,
            criado_por: usuario?.nome || 'Desconhecido',
        };
        let data, error;
        for (let tentativa = 0; tentativa < 5; tentativa++) {
            payload.id = novoId;
            ({ data, error } = await supabase.from('pedidos').insert([payload]).select());
            if (!error || error.code !== '23505') break;
            novoId += 1;
        }
        if (error) { avisar('Erro ao duplicar O.S.: ' + error.message, 'erro'); return; }
        if (data && data.length > 0) {
            // Clona pedido_itens (sem pedido_pagamentos, igual ao texto acima
            // que já descarta os pagamentos da OS original).
            // Clone transacional. Antes a falha ao copiar os itens só aparecia
            // no console: a O.S. nascia vazia e ninguém era avisado.
            const { pedido_itens, erro } = await clonarItensParaPedido(data[0].id, pedido.pedido_itens);
            if (erro) console.error('Erro ao clonar itens da OS:', erro);

            setPedidos([{ ...data[0], pedido_itens: pedido_itens || [], pedido_pagamentos: [] }, ...pedidos]);
            if (erro) avisar(`O.S. #${data[0].id} foi criada, mas sem os itens: ${erro.message}`, 'erro');
            else avisar(`O.S. duplicada como #${data[0].id}.`, 'sucesso');
        }
    }

    // === FUNÇÕES ORÇAMENTOS PRÉ PRONTOS ===
    // A RLS só deixa Administrador gravar (orcpp_write). Para os outros níveis
    // o update e o delete não mudam linha nenhuma e NÃO devolvem erro: a
    // resposta vem vazia. Antes esse "nada" ia para o lugar do texto na lista
    // e a tela quebrava ao redesenhar. Agora gravação sem linha é recusa.
    const SO_ADMIN_PRE = 'Só administrador pode alterar os textos pré-prontos.';
    // O miolo de salvar um texto pré-pronto, sem o modal: usado pelo modal de
    // hoje e pela tela nova (app/(app)/preprontos). Devolve { texto } ou { erro }.
    async function gravarOrcamentoPre({ id, titulo, texto, empresa }) {
        const payload = { titulo, texto, empresa: empresa || 'Berlim' };
        const { data, error } = id
            ? await supabase.from('orcamentos_pre_prontos').update(payload).eq('id', id).select()
            : await supabase.from('orcamentos_pre_prontos').insert([payload]).select();
        // 42501: o insert barrado pela RLS, esse sim volta como erro.
        if (error) return { erro: error.code === '42501' ? SO_ADMIN_PRE : 'Erro ao salvar o texto: ' + error.message };
        if (!data?.length) return { erro: SO_ADMIN_PRE };
        // Pela função: o tempo real pode ter mexido na lista enquanto gravava.
        if (id) setOrcamentosPreProntos(lista => lista.map(o => o.id === id ? data[0] : o));
        else setOrcamentosPreProntos(lista => lista.some(o => o.id === data[0].id) ? lista : [data[0], ...lista]);
        return { texto: data[0] };
    }

    async function salvarOrcamentoPre(e) {
        e.preventDefault();
        const r = await gravarOrcamentoPre(novoOrcamentoPre);
        if (r.erro) { avisar(r.erro, 'erro'); return; }
        setModalOrcamentoPreAberto(false);
    }

    // O miolo de excluir, sem a pergunta (a tela nova confirma do jeito dela).
    async function apagarOrcamentoPre(id) {
        const { data, error } = await supabase.from('orcamentos_pre_prontos').delete().eq('id', id).select('id');
        if (error) return { erro: 'Erro: ' + error.message };
        if (!data?.length) return { erro: SO_ADMIN_PRE };
        setOrcamentosPreProntos(lista => lista.filter(o => o.id !== id));
        return {};
    }

    async function excluirOrcamentoPre(id) {
        if (!(await confirmar('Excluir este modelo pré-pronto?'))) return;
        const r = await apagarOrcamentoPre(id);
        if (r.erro) avisar(r.erro, 'erro');
    }

    // === FUNÇÕES ORÇAMENTOS FORMALIZADOS ===
    async function salvarOrcamentoFormalizado(e, querImprimir = false) {
        if (e) e.preventDefault();

        // Mesma regra do salvarOS: nome digitado sem escolher no autocomplete pode
        // ser orçamento avulso (legítimo) ou seleção esquecida — só quem cadastra
        // sabe. Campo vazio não pergunta, pra não virar clique reflexo.
        if (novoPedido.cliente?.trim() && !novoPedido.cliente_id) {
            const querSalvarAvulso = await confirmar(
                'Nenhum cliente do cadastro foi selecionado para este orçamento.\n\n' +
                'Salvar assim mesmo? O nome digitado continua no orçamento, mas ele não fica ' +
                'vinculado ao cadastro — sem telefone no PDF e sem aviso de cliente problemático.\n\n' +
                'Para vincular, cancele e escolha o cliente na lista.'
            );
            if (!querSalvarAvulso) return;
        }

        const r = await gravarOrcamento({
            antes: orcamentoFormalizadoEmEdicao,
            campos: {
                cliente: novoPedido.cliente,
                cliente_id: novoPedido.cliente_id || null,
                // Cliente clicado agora; senão o vínculo gravado; senão o telefone que já
                // estava no orçamento (reedição sem mexer no cliente). Nunca busca por
                // nome: com homônimo (13 "Silvana" no cadastro) isso gravava o telefone
                // de outra pessoa no orçamento e no PDF impresso.
                telefone: clienteSelecionadoInfo?.telefone
                    ?? (novoPedido.cliente_id ? clientes.find(c => c.id === novoPedido.cliente_id)?.telefone : undefined)
                    ?? orcamentoFormalizadoEmEdicao?.telefone ?? '',
                observacoes: novoPedido.servico,
                prazo_producao: novoPedido.prazo_producao,
                valor: paraCentavos(novoPedido.valor_total),
            },
            itens: itensPedido,
        });
        if (!r.orcamento) return;
        // Cabeçalho gravou e os itens não: o modal fica aberto para tentar de
        // novo; um orçamento novo vira a edição dele, para não criar um segundo.
        if (r.semItens) { if (!orcamentoFormalizadoEmEdicao) setOrcamentoFormalizadoEmEdicao(r.orcamento); return; }
        setModalOrcamentoFormalizadoAberto(false);
        if (querImprimir) baixarPDFOrcamento(r.orcamento);
    }

    // O miolo de salvar um orçamento formalizado, sem a pergunta do cliente
    // avulso e sem o modal: o de hoje (salvarOrcamentoFormalizado) e o novo
    // (components/prototipos/OrcamentoPorCima.jsx) gravam por aqui. `antes` é o
    // orçamento gravado (null num novo); `itens` vêm no formato do carrinho.
    // Devolve { orcamento } quando tudo gravou; { orcamento, semItens: true }
    // quando o cabeçalho gravou e os itens não (salvar de novo completa este);
    // {} quando nada gravou. Os erros já saem avisados.
    async function gravarOrcamento({ antes, campos, itens }) {
        const payload = {
            cliente: campos.cliente,
            cliente_id: campos.cliente_id || null,
            telefone: campos.telefone ?? '',
            produto: itens.map(i => i.nome).join(', ') || 'Serviços Diversos',
            // Coluna legada, mantida preenchida com o mesmo texto de observacoes
            // (não mais com o bloco serializado). Os itens vivem em orcamento_itens.
            descricao: campos.observacoes || '',
            quantidade: 1,
            valor: campos.valor,
            observacoes: campos.observacoes,
            // Prazo de produção num campo próprio (antes ia nas observações).
            prazo_producao: (campos.prazo_producao || '').trim() || null,
            criado_por: usuario?.nome || 'Desconhecido'
        };

        // Enquanto supabase/orcamentos_prazo_producao_migration.sql não rodar, a
        // coluna não existe: grava o resto e avisa, em vez de perder o orçamento.
        const semColunaPrazo = (error) => !!error && /prazo_producao/.test(error.message || '');
        async function gravar(consulta) {
            let r = await consulta(payload);
            if (semColunaPrazo(r.error)) {
                const semPrazo = { ...payload };
                delete semPrazo.prazo_producao;
                r = await consulta(semPrazo);
                if (!r.error) avisar('Orçamento salvo, mas sem o prazo: falta rodar supabase/orcamentos_prazo_producao_migration.sql no Supabase.', 'erro');
            }
            return r;
        }

        const { data, error } = await gravar(antes
            ? p => supabase.from('orcamentos_formalizados').update(p).eq('id', antes.id).select()
            : p => supabase.from('orcamentos_formalizados').insert([p]).select());
        if (error) { avisar('Erro: ' + error.message, 'erro'); return {}; }
        if (!data?.length) return {};
        const cab = data[0];

        // Mesma correção do salvarItensPagamentosDoPedido, pelo mesmo motivo.
        const { orcamento_itens, erro } = await gravarItensOrcamento(cab.id, itens);
        if (erro) {
            console.error('Erro ao gravar itens do orçamento:', erro);
            avisar('Não foi possível gravar os itens do orçamento: ' + erro.message + '\n\nNada foi alterado — os itens anteriores continuam salvos. Tente novamente.', 'erro');
            // Cabeçalho gravou, itens não foram tocados: reflete só o cabeçalho.
            if (antes) {
                setOrcamentosFormalizados(prev => prev.map(o => (o.id === cab.id ? { ...o, ...cab } : o)));
                return { orcamento: { ...antes, ...cab }, semItens: true };
            }
            const criado = { ...cab, orcamento_itens: [] };
            setOrcamentosFormalizados(prev => [criado, ...prev]);
            return { orcamento: criado, semItens: true };
        }
        const orcamento = { ...cab, orcamento_itens };
        setOrcamentosFormalizados(prev => antes ? prev.map(o => (o.id === cab.id ? orcamento : o)) : [orcamento, ...prev]);
        return { orcamento };
    }

    async function baixarPDFOrcamento(orc) {
        setOsParaImprimir(null);
        setOrcamentoParaImprimir(orc);
        
        // Dados do cliente no PDF vêm do vínculo. Antes era .eq('nome', ...).single(),
        // que com homônimo tinha dois desfechos, ambos ruins: erro silencioso (single()
        // exige exatamente 1 linha, e há 13 "Silvana") ou, pior, endereço e documento
        // de outra pessoa impressos no orçamento. Sem vínculo, imprime sem clienteInfo.
        if (orc.cliente_id) {
            const { data } = await supabase.from('clientes').select('*').eq('id', orc.cliente_id).maybeSingle();
            if (data) setOrcamentoParaImprimir(prev => ({...prev, clienteInfo: data}));
        }
        
        setTimeout(() => window.print(), 200);
    }
    
    function abrirEdicaoOrcamento(orcamento) {
        const obs = observacoesDoOrcamento(orcamento);

        setOrcamentoFormalizadoEmEdicao(orcamento);
        setBuscaCliente(orcamento.cliente);
        setClienteSelecionadoInfo(null);
        setItensPedido(itensDoOrcamento(orcamento));
        setNovoPedido({
            cliente: orcamento.cliente,
            // Sem isso, reabrir e salvar um orçamento já vinculado zerava o
            // cliente_id — a edição apagaria justamente o vínculo que se quer manter.
            cliente_id: orcamento.cliente_id || null,
            servico: obs || '',
            prazo_producao: orcamento.prazo_producao || '',
            valor_total: formatarMoeda(Math.round(orcamento.valor).toString()),
            status: 'Orçamento',
            data_pedido: obterDataAtual(),
            prazo: '',
            responsavel: usuario?.nome || '',
            entrega: false
        });
        setModalOrcamentoFormalizadoAberto(true);
    }
    
    function transformarEmOS(orcamento) {
        setPedidoEmEdicao(null);
        setBuscaCliente(orcamento.cliente);
        setClienteSelecionadoInfo(null);
        setItensPedido(itensDoOrcamento(orcamento));
        setNovoPedido({
            cliente: orcamento.cliente,
            // Carrega o vínculo do orçamento pra OS que nasce dele: sem isso, todo
            // orçamento aprovado geraria uma OS sem cliente_id e a confirmação de
            // venda avulsa apareceria em cima de um cliente que já estava vinculado.
            cliente_id: orcamento.cliente_id || null,
            servico: '',
            valor_total: formatarMoeda(Math.round(orcamento.valor).toString()),
            status: 'Produzir',
            data_pedido: obterDataAtual(),
            prazo: '',
            responsavel: usuario?.nome || '',
            entrega: false
        });
        setIdOrcamentoOrigem(orcamento.id);
        setModalAberto(true);
    }
    
    async function excluirOrcamentoFormalizado(id) {
        if (!(await confirmar('Excluir este orçamento formalizado?'))) return;
        const { error } = await supabase.from('orcamentos_formalizados').delete().eq('id', id);
        if (!error) setOrcamentosFormalizados(orcamentosFormalizados.filter(o => o.id !== id));
        else avisar('Erro: ' + error.message, 'erro');
    }

    // Grava um produto do catálogo (novo sem id) e devolve { ok, registro, erro }.
    // `preco_base` em centavos (número) ou no texto do modal de hoje ("12,50").
    async function gravarProduto(p) {
        const preco = typeof p.preco_base === 'string' ? paraCentavos(p.preco_base) : (Number.isFinite(p.preco_base) ? Math.round(p.preco_base) : 0);
        const campos = { nome: p.nome || '', texto_padrao: p.texto_padrao || '', preco_base: preco };
        const { data, error } = p.id
            ? await supabase.from('produtos').update(campos).eq('id', p.id).select()
            : await supabase.from('produtos').insert([campos]).select();
        if (error || !data?.[0]) return { ok: false, erro: error?.message || 'O banco não devolveu o produto.' };
        setProdutos(prev => p.id ? prev.map(x => x.id === p.id ? data[0] : x) : [...prev.filter(x => x.id !== data[0].id), data[0]]);
        return { ok: true, registro: data[0] };
    }
    async function salvarProduto(e) {
        e.preventDefault();
        setSalvandoProduto(true);
        const r = await gravarProduto(novoProduto);
        if (r.ok) { setModalProdutoAberto(false); setNovoProduto({ id: null, nome: '', texto_padrao: '', preco_base: '' }); }
        else avisar((novoProduto.id ? 'Falha ao atualizar: ' : 'Falha ao salvar: ') + r.erro, 'erro');
        setSalvandoProduto(false);
    }

    // Grava um fornecedor (novo sem id) e devolve { ok, registro, erro }. O
    // modal de hoje grava direto; o do protótipo de Cadastros passa por aqui.
    async function gravarFornecedor(f) {
        const campos = { nome: f.nome || '', contato: f.contato || '', observacoes: f.observacoes || '', tipo: f.tipo || 'Terceirização' };
        const { data, error } = f.id
            ? await supabase.from('fornecedores').update(campos).eq('id', f.id).select()
            : await supabase.from('fornecedores').insert([campos]).select();
        if (error || !data?.[0]) return { ok: false, erro: error?.message || 'O banco não devolveu o fornecedor.' };
        setFornecedores(prev => f.id ? prev.map(x => x.id === f.id ? data[0] : x) : [...prev.filter(x => x.id !== data[0].id), data[0]]);
        return { ok: true, registro: data[0] };
    }

    // Produto novo cadastrado de dentro do novo modal de O.S., sem o modal de
    // produto: grava e já entra no catálogo da memória. preco_base em centavos.
    // Devolve { produto } ou { erro } com o texto para mostrar.
    async function criarProduto({ nome, texto_padrao, preco_base }) {
        const { data, error } = await supabase.from('produtos').insert([{ nome, texto_padrao: texto_padrao || '', preco_base }]).select();
        if (error || !data?.length) return { erro: 'Não foi possível cadastrar o produto: ' + (error?.message || 'o banco não devolveu o cadastro') };
        setProdutos(prev => [...prev, data[0]]);
        return { produto: data[0] };
    }

    // Busca o catálogo direto do banco (sem esperar o Realtime), pra usar em
    // pontos onde é crítico não trabalhar com uma lista de produtos desatualizada
    // — ex: ao focar o campo de busca de item dentro de um pedido já aberto.
    async function atualizarCatalogoProdutos() {
        const { data } = await supabase.from('produtos').select('*').order('ordem', { ascending: true });
        if (data) setProdutos(data);
    }

    async function criarCopiaRecorrente(contaOriginal) {
        const parcelaAtual = contaOriginal.recorrente_parcela_atual || 1;
        const totalParcelas = contaOriginal.recorrente_total_parcelas;
        // Parcelamento com fim definido (ex: 10x): ao pagar a última parcela, não gera cópia nova.
        if (totalParcelas && parcelaAtual >= totalParcelas) return;

        const copiaPendente = {
            descricao: contaOriginal.descricao,
            // Zero de propósito, decisão do financeiro — não é esquecimento.
            // Nem toda recorrente tem valor fixo: a energia e a água mudam todo
            // mês, e copiar o valor anterior colocaria um número com cara de
            // certo numa conta que ainda não chegou. Zerada, ela obriga a
            // conferir a fatura antes de pagar. O custo aceito é redigitar o
            // valor das fixas (contador, plano, assinaturas) a cada mês.
            valor: 0,
            vencimento: adicionarMesData(contaOriginal.vencimento),
            status: 'Pendente',
            recorrente: true,
            recorrente_total_parcelas: totalParcelas || null,
            recorrente_parcela_atual: parcelaAtual + 1,
            categoria: contaOriginal.categoria || 'Despesa',
            fornecedor_id: contaOriginal.fornecedor_id || null,
            // Vínculo com quem gerou. O banco tem índice único nesta coluna
            // (ver supabase/contas_recorrentes_sem_duplicata_migration.sql):
            // uma conta gera no máximo uma sucessora, aconteça o que acontecer
            // na tela.
            recorrente_origem_id: contaOriginal.id,
        };
        const { data: novaCopia, error } = await supabase.from('contas_pagar').insert([copiaPendente]).select();

        // 23505 = a sucessora desta conta já existe. Não é erro: é a trava
        // fazendo o trabalho dela quando a conta é paga, reaberta e paga de
        // novo. Seguir em silêncio é o comportamento certo — o usuário não
        // pediu uma cobrança nova, ele só marcou a conta como paga.
        if (error?.code === '23505') return;

        if (error) {
            console.error('Erro ao gerar a próxima cobrança recorrente:', error);
            avisar(`A conta foi marcada como paga, mas a próxima cobrança de "${contaOriginal.descricao}" não foi criada: ${error.message}\n\nLance-a manualmente ou tente pagar novamente.`, 'erro');
            return;
        }
        if (novaCopia) {
            setContasPagar(prev => [...prev, novaCopia[0]]);
        }
    }

    async function concluirConta(id) {
        const contaAnterior = contasPagar.find(c => c.id === id);
        if (!contaAnterior || contaAnterior.status === 'Pago') return;
        if (!(await confirmar(`Deseja marcar a conta "${contaAnterior.descricao}" como paga?`))) return;
        const r = await pagarConta(id);
        if (r.erro) avisar(r.erro, 'erro');
    }

    // O miolo de marcar uma conta como paga, sem a pergunta (a tela nova
    // confirma no próprio botão). Recorrente paga gera o mês seguinte.
    async function pagarConta(id) {
        const contaAnterior = contasPagar.find(c => c.id === id);
        if (!contaAnterior) return { erro: 'Conta não encontrada.' };
        if (contaAnterior.status === 'Pago') return {};
        const { data, error } = await supabase.from('contas_pagar').update({ status: 'Pago' }).eq('id', id).select();
        if (error || !data?.length) return { erro: 'Falha ao concluir: ' + (error?.message || 'sem permissão para alterar esta conta') };
        setContasPagar(prev => prev.map(c => c.id === id ? data[0] : c));
        if (contaAnterior.recorrente) await criarCopiaRecorrente(data[0]);
        return { conta: data[0] };
    }

    const [salvandoConta, setSalvandoConta] = useState(false);
    async function salvarConta(e) {
        e.preventDefault();
        setSalvandoConta(true);
        const contaFormatada = {
            descricao: novaConta.descricao,
            valor: paraCentavos(novaConta.valor),
            vencimento: novaConta.vencimento,
            status: novaConta.status,
            recorrente: novaConta.recorrente,
            recorrente_total_parcelas: novaConta.recorrente ? (novaConta.recorrente_total_parcelas || null) : null,
            recorrente_parcela_atual: novaConta.recorrente_parcela_atual || 1,
            categoria: novaConta.categoria || 'Despesa',
            fornecedor_id: novaConta.categoria && novaConta.categoria !== 'Despesa' ? (novaConta.fornecedor_id || null) : null
        };
        const r = await gravarConta(novaConta.id || null, contaFormatada);
        if (r.erro) avisar(r.erro, 'erro');
        else setModalContaAberto(false);
        setSalvandoConta(false);
    }

    // O miolo de salvar uma conta, sem o modal: usado pelo modal de hoje e pelo
    // modal novo do Financeiro. `contaFormatada` já vem com o valor em centavos.
    // Devolve { conta } ou { erro }.
    async function gravarConta(id, contaFormatada) {
        if (id) {
            const contaAnterior = contasPagar.find(c => c.id === id);
            const tornouPaga = contaAnterior && contaAnterior.status !== 'Pago' && contaFormatada.status === 'Pago';
            // A outra porta de entrada: a conta JÁ estava paga e só agora foi
            // marcada como recorrente. Esperando apenas "tornou paga", esse caso
            // nunca disparava — ela não vai ficar paga de novo — e a recorrência
            // ficava marcada sem gerar mês nenhum, para sempre. Era o que tinha
            // acontecido com o plano odontológico e com Assinaturas.
            //
            // Só a TRANSIÇÃO conta, de propósito. Chamar a cópia em todo
            // salvamento de conta paga e recorrente seria idempotente para as
            // contas novas (o índice único em recorrente_origem_id barra a
            // segunda sucessora), mas as anteriores à migração não têm esse
            // vínculo preenchido — editar a descrição de uma delas criaria uma
            // sucessora duplicada para um mês que já existe.
            const tornouRecorrente = contaAnterior && !contaAnterior.recorrente && contaFormatada.recorrente;
            const jaPaga = contaFormatada.status === 'Pago';

            const { data, error } = await supabase.from('contas_pagar').update(contaFormatada).eq('id', id).select();
            if (error || !data?.length) return { erro: 'Falha ao atualizar (Tabela contas_pagar existe no Supabase?): ' + (error?.message || 'sem permissão para alterar esta conta') };
            setContasPagar(prev => prev.map(c => c.id === id ? data[0] : c));
            if (contaFormatada.recorrente && (tornouPaga || (tornouRecorrente && jaPaga))) {
                await criarCopiaRecorrente(data[0]);
            }
            return { conta: data[0] };
        }
        const { data, error } = await supabase.from('contas_pagar').insert([contaFormatada]).select();
        if (error || !data?.length) return { erro: 'Falha ao salvar (Tabela contas_pagar existe no Supabase?): ' + (error?.message || 'Erro desconhecido') };
        setContasPagar(prev => [...prev, data[0]]);
        // Lançar uma conta que já nasce paga e recorrente — a de agosto
        // registrada em setembro, por exemplo — é pagar uma recorrente.
        // Sem isto, o cadastro novo nunca passava por criarCopiaRecorrente
        // e o mês seguinte não aparecia.
        if (contaFormatada.recorrente && contaFormatada.status === 'Pago') {
            await criarCopiaRecorrente(data[0]);
        }
        return { conta: data[0] };
    }

    // Trocar a situação de uma empresa de faturamento (Em Análise, Aprovado,
    // Reprovado) direto da gaveta da tela nova, sem abrir o modal.
    async function mudarSituacaoEmpresa(id, status) {
        const { data, error } = await supabase.from('empresas_faturamento').update({ status }).eq('id', id).select();
        if (error || !data?.length) return { erro: 'Falha ao atualizar a empresa: ' + (error?.message || 'sem permissão para alterar') };
        setEmpresasFaturamento(prev => prev.map(x => x.id === id ? data[0] : x));
        return { empresa: data[0] };
    }

    const [salvandoEmpresa, setSalvandoEmpresa] = useState(false);
    async function salvarEmpresaFaturamento(e) {
        e.preventDefault();
        setSalvandoEmpresa(true);
        const payload = { nome: novaEmpresaFaturamento.nome, cnpj: novaEmpresaFaturamento.cnpj, status: novaEmpresaFaturamento.status, observacoes: novaEmpresaFaturamento.observacoes };
        if (novaEmpresaFaturamento.id) {
            const { data, error } = await supabase.from('empresas_faturamento').update(payload).eq('id', novaEmpresaFaturamento.id).select();
            if (!error && data) {
                setEmpresasFaturamento(empresasFaturamento.map(x => x.id === data[0].id ? data[0] : x));
            }
            else if (error) avisar('Falha ao atualizar (A tabela empresas_faturamento foi criada?): ' + error.message, 'erro');
        } else {
            const { data, error } = await supabase.from('empresas_faturamento').insert([payload]).select();
            if (!error && data) {
                setEmpresasFaturamento([...empresasFaturamento, data[0]]);
            }
            else if (error) avisar('Falha ao salvar (A tabela empresas_faturamento foi criada?): ' + error.message, 'erro');
        }
        setModalEmpresaFaturamentoAberto(false);
        setSalvandoEmpresa(false);
    }

    async function excluirEmpresaFaturamento(id) {
        if (!(await confirmar('Deseja excluir esta empresa?'))) return;
        const { error } = await supabase.from('empresas_faturamento').delete().eq('id', id);
        if (!error) setEmpresasFaturamento(empresasFaturamento.filter(x => x.id !== id));
    }

    // { jaConfirmado }: o protótipo de Cadastros já perguntou no próprio botão.
    async function excluirProduto(id, e, { jaConfirmado = false } = {}) {
        e?.stopPropagation(); // Evita que o clique no lixo abra a tela de edição
        
        if (!jaConfirmado && !(await confirmar("Tem certeza que deseja excluir este produto do catálogo?"))) return;

        const { error } = await supabase.from('produtos').delete().eq('id', id);

        if (error) {
            avisar('Erro ao excluir produto: ' + error.message, 'erro');
        } else {
            setProdutos(produtos.filter(p => p.id !== id));
        }
    }

    async function excluirConta(id) {
        if (!(await confirmar('Deseja excluir esta conta?'))) return;
        const { error } = await supabase.from('contas_pagar').delete().eq('id', id);
        if (!error) setContasPagar(contasPagar.filter(x => x.id !== id));
    }

    async function duplicarProduto(produto) {
        const payload = { nome: produto.nome + ' (cópia)', texto_padrao: produto.texto_padrao, preco_base: produto.preco_base, ordem: produtos.length };
        const { data, error } = await supabase.from('produtos').insert([payload]).select();
        if (!error && data) { setProdutos([...produtos, data[0]]); avisar('Produto duplicado.', 'sucesso'); }
        else avisar('Erro ao duplicar produto: ' + (error?.message || 'erro desconhecido'), 'erro');
    }

    async function duplicarFornecedor(fornecedor) {
        const payload = { nome: fornecedor.nome + ' (cópia)', contato: fornecedor.contato, observacoes: fornecedor.observacoes, tipo: fornecedor.tipo };
        const { data, error } = await supabase.from('fornecedores').insert([payload]).select();
        if (!error && data) { setFornecedores([...fornecedores, data[0]]); avisar('Fornecedor duplicado.', 'sucesso'); }
        else avisar('Erro ao duplicar fornecedor: ' + (error?.message || 'erro desconhecido'), 'erro');
    }

    // Duplica uma conta a pagar como um lançamento novo e independente — nunca
    // como recorrente (evitaria criar um encadeamento de parcelas indesejado).
    async function duplicarConta(conta) {
        const payload = {
            descricao: conta.descricao,
            valor: conta.valor,
            vencimento: conta.vencimento,
            status: 'Pendente',
            recorrente: false,
            recorrente_total_parcelas: null,
            recorrente_parcela_atual: 1,
            categoria: conta.categoria || 'Despesa',
            fornecedor_id: conta.fornecedor_id || null,
        };
        const { data, error } = await supabase.from('contas_pagar').insert([payload]).select();
        if (!error && data) { setContasPagar(prev => [...prev, data[0]]); avisar('Conta duplicada.', 'sucesso'); }
        else avisar('Erro ao duplicar conta: ' + (error?.message || 'erro desconhecido'), 'erro');
    }

    async function handleDragStartProduto(e, index) {
        setDraggedProdutoIndex(index);
        e.dataTransfer.effectAllowed = "move";
    }

    async function handleDropProduto(e, targetIndex) {
        e.preventDefault();
        if (draggedProdutoIndex === null || draggedProdutoIndex === targetIndex) return;
        const de = draggedProdutoIndex;
        setDraggedProdutoIndex(null);
        await reordenarProduto(de, targetIndex);
    }

    // Leva o produto da posição `de` para `para` e grava a ordem de todos. É a
    // ordem em que o catálogo aparece no modal de O.S. Usada pelo arrastar da
    // tabela de hoje e pelo protótipo de Cadastros.
    async function reordenarProduto(de, para) {
        if (de === para || de < 0 || para < 0 || de >= produtos.length || para >= produtos.length) return;
        const novaLista = [...produtos];
        const [itemArrastado] = novaLista.splice(de, 1);
        novaLista.splice(para, 0, itemArrastado);

        const listaComOrdem = novaLista.map((prod, idx) => ({ ...prod, ordem: idx }));
        setProdutos(listaComOrdem);

        const payloadSupabase = listaComOrdem.map(p => ({
            id: p.id,
            nome: p.nome,
            texto_padrao: p.texto_padrao,
            preco_base: p.preco_base,
            ordem: p.ordem
        }));
        
        const { error } = await supabase.from('produtos').upsert(payloadSupabase);
        if (error) {
            console.error("Erro ao reordenar produtos:", error);
            avisar("Erro ao reordenar produtos: " + error.message, 'erro');
        }
    }

    // Grava um cliente (novo sem id) e devolve { ok, registro, erro, duplicado }.
    // O modal de hoje e o do protótipo de Cadastros passam por aqui: WhatsApp
    // repetido não entra, e mudar nome ou empresa atualiza as O.S. e orçamentos
    // ligados ao cadastro.
    // - empresaAntes: com empresa no cadastro, a coluna existe e pode ser limpa.
    // - rotuloAntes: o "Nome • Empresa" de antes, para saber se ele mudou.
    async function gravarCliente(c) {
        const campos = { nome: c.nome, telefone: c.telefone, email: c.email, observacoes: c.observacoes, cliente_problema: c.cliente_problema || false };
        // A empresa só vai quando há o que gravar ou o que limpar: até a
        // migração rodar (clientes_empresa_migration.sql), a coluna não existe e
        // o banco recusaria o cadastro inteiro por causa dela.
        const empresa = (c.empresa || '').trim();
        if (empresa || c.empresaAntes) campos.empresa = empresa || null;

        if (campos.telefone && campos.telefone.trim() !== '') {
            const duplicado = await acharTelefoneDuplicado(campos.telefone, c.id);
            if (duplicado) return { ok: false, duplicado, erro: `Este WhatsApp já está no cadastro de "${duplicado.nome}".` };
        }

        const { data, error } = c.id
            ? await supabase.from('clientes').update(campos).eq('id', c.id).select()
            : await supabase.from('clientes').insert([campos]).select();
        if (error || !data?.[0]) return { ok: false, erro: error?.message || 'O banco não devolveu o cliente.' };
        let aviso = null;
        // A O.S. e o orçamento guardam o nome do cliente como texto. Mudou o
        // nome ou a empresa, os que estão ligados a este cadastro passam a
        // mostrar o novo — senão a empresa só apareceria nas O.S. novas.
        const rotulo = rotuloCliente(data[0]);
        if (c.id && c.rotuloAntes && rotulo !== c.rotuloAntes) {
            const [os, orc] = await Promise.all([
                supabase.from('pedidos').update({ cliente: rotulo }).eq('cliente_id', c.id),
                supabase.from('orcamentos_formalizados').update({ cliente: rotulo }).eq('cliente_id', c.id),
            ]);
            if (os.error || orc.error) aviso = `Cliente salvo, mas parte das O.S. e orçamentos ainda mostra "${c.rotuloAntes}": ${(os.error || orc.error).message}`;
        }
        setTriggerRealtime(prev => prev + 1);
        return { ok: true, registro: data[0], aviso };
    }
    async function salvarCliente(e) {
        e.preventDefault();
        setSalvandoCliente(true);
        const r = await gravarCliente(novoCliente);
        if (r.duplicado) avisar('Aviso: Este número de WhatsApp/Telefone já está cadastrado no cliente "' + r.duplicado.nome + '"!');
        else if (!r.ok) avisar((novoCliente.id ? 'Falha ao atualizar: ' : 'Falha ao salvar: ') + r.erro, 'erro');
        else {
            if (r.aviso) avisar(r.aviso, 'erro');
            // Cliente novo criado de dentro do modal de O.S.: já fica escolhido nela.
            if (!novoCliente.id) {
                setNovoPedido({ ...novoPedido, cliente: rotuloCliente(r.registro), cliente_id: r.registro.id });
                setBuscaCliente(rotuloCliente(r.registro));
                setClienteSelecionadoInfo({ id: r.registro.id, telefone: r.registro.telefone });
            }
            setModalClienteAberto(false); setNovoCliente({ id: null, nome: '', telefone: '', email: '', observacoes: '', cliente_problema: false });
        }
        setSalvandoCliente(false);
    }

    // Cliente novo cadastrado de dentro do novo modal de O.S., com as regras do
    // salvarCliente: WhatsApp repetido não entra, e a empresa só vai quando há
    // (até a migração rodar, a coluna não existe). Devolve { cliente } ou
    // { erro } com o texto para mostrar.
    async function criarCliente({ nome, telefone, email, observacoes, cliente_problema, empresa }) {
        const dados = { nome: (nome || '').trim(), telefone: telefone || '', email: email || '', observacoes: observacoes || '', cliente_problema: !!cliente_problema };
        if ((empresa || '').trim()) dados.empresa = empresa.trim();
        if (!dados.nome) return { erro: 'Falta o nome do cliente.' };
        if (dados.telefone.trim()) {
            const duplicado = await acharTelefoneDuplicado(dados.telefone);
            if (duplicado) return { erro: `Este WhatsApp já está cadastrado no cliente "${duplicado.nome}".` };
        }
        const { data, error } = await supabase.from('clientes').insert([dados]).select();
        if (error || !data?.length) return { erro: 'Não foi possível cadastrar o cliente: ' + (error?.message || 'o banco não devolveu o cadastro') };
        setTriggerRealtime(prev => prev + 1);
        return { cliente: data[0] };
    }

    async function salvarNotaFiscal(e) {
        e.preventDefault();
        setSalvandoNotaFiscal(true);
        const r = await gravarNotaFiscal(notaFiscalEmEdicao.id, {
            servico_feito: notaFiscalEmEdicao.servico_feito,
            valor_pago: notaFiscalEmEdicao.valor_pago ? paraCentavos(notaFiscalEmEdicao.valor_pago) : null,
            observacoes: notaFiscalEmEdicao.observacoes,
            cliente: notaFiscalEmEdicao.cliente,
            tipo_nota: notaFiscalEmEdicao.tipo_nota,
            forma_pagamento: notaFiscalEmEdicao.forma_pagamento,
            forma_transporte: notaFiscalEmEdicao.forma_transporte,
        });
        if (r.erro) avisar(r.erro, 'erro');
        else setModalNotaFiscalAberto(false);
        setSalvandoNotaFiscal(false);
    }

    // O miolo de salvar o preenchimento interno de uma nota, sem o modal: usado
    // pelo modal de hoje e pelo modal novo do Financeiro. O valor já vem em
    // centavos. Pagamento e transporte só valem na DANFE. Devolve { nota } ou { erro }.
    async function gravarNotaFiscal(id, campos) {
        const ehDanfe = campos.tipo_nota === 'DANFE';
        const payload = {
            servico_feito: campos.servico_feito,
            valor_pago: campos.valor_pago ?? null,
            observacoes: campos.observacoes,
            cliente: campos.cliente,
            tipo_nota: campos.tipo_nota || null,
            forma_pagamento: ehDanfe ? (campos.forma_pagamento || null) : null,
            forma_transporte: ehDanfe ? (campos.forma_transporte || null) : null,
        };
        const { data, error } = await supabase.from('notas_fiscais').update(payload).eq('id', id).select();
        if (error || !data?.length) return { erro: 'Falha ao atualizar nota: ' + (error?.message || 'sem permissão para alterar esta nota') };
        setNotasFiscais(prev => prev.map(n => n.id === id ? data[0] : n));
        return { nota: data[0] };
    }

    async function duplicarNotaFiscal(nota) {
        const payload = {
            cliente: nota.cliente,
            razao_social: nota.razao_social,
            cnpj: nota.cnpj,
            endereco: nota.endereco,
            contato: nota.contato,
            forma_envio: nota.forma_envio,
            observacao_cliente: nota.observacao_cliente,
            servico_feito: nota.servico_feito,
            valor_pago: nota.valor_pago,
            tipo_nota: nota.tipo_nota,
            forma_pagamento: nota.forma_pagamento,
            forma_transporte: nota.forma_transporte,
            observacoes: nota.observacoes,
            concluido: false,
        };
        const { data, error } = await supabase.from('notas_fiscais').insert([payload]).select();
        if (!error && data) { setNotasFiscais(prev => [data[0], ...prev]); avisar('Nota fiscal duplicada.', 'sucesso'); }
        else avisar('Erro ao duplicar nota fiscal: ' + (error?.message || 'erro desconhecido'), 'erro');
    }

    async function concluirNotaFiscal(id) {
        if (!(await confirmar('Deseja realmente marcar esta nota como concluída? Ela não aparecerá mais nesta lista.'))) return;
        const r = await marcarNotaConcluida(id);
        if (r.erro) avisar(r.erro, 'erro');
    }

    // O miolo de concluir uma nota, sem a pergunta (a tela nova confirma no
    // próprio botão).
    async function marcarNotaConcluida(id) {
        const { data, error } = await supabase.from('notas_fiscais').update({ concluido: true }).eq('id', id).select();
        if (error || !data?.length) return { erro: 'Falha ao concluir: ' + (error?.message || 'sem permissão para alterar esta nota') };
        setNotasFiscais(prev => prev.map(n => n.id === id ? data[0] : n));
        return { nota: data[0] };
    }

    async function excluirNotaFiscal(id) {
        if (!(await confirmar('Deseja excluir esta nota fiscal? Essa ação não pode ser desfeita.'))) return;
        const { error } = await supabase.from('notas_fiscais').delete().eq('id', id);
        if (!error) setNotasFiscais(notasFiscais.filter(n => n.id !== id));
        else avisar('Falha ao excluir: ' + error.message, 'erro');
    }

    // Devolve a nota nova. `jaConfirmado`: quem chama já perguntou (o protótipo
    // do Financeiro confirma no próprio botão, com o segundo clique).
    async function reabrirNotaFiscal(nota, { jaConfirmado = false } = {}) {
        if (!jaConfirmado && !(await confirmar(`Deseja gerar uma nova nota pendente para "${nota.razao_social || nota.cnpj}"?`))) return null;

        const payload = {
            razao_social: nota.razao_social,
            cnpj: nota.cnpj,
            endereco: nota.endereco,
            contato: nota.contato,
            forma_envio: nota.forma_envio,
            observacao_cliente: nota.observacao_cliente,
            cliente: '',
            servico_feito: '',
            valor_pago: null,
            observacoes: '',
            tipo_nota: null,
            forma_pagamento: null,
            forma_transporte: null,
            concluido: false
        };

        const { data, error } = await supabase.from('notas_fiscais').insert([payload]).select();
        if (!error && data) {
            setNotasFiscais(prev => [data[0], ...prev]);
            return data[0];
        }
        avisar('Falha ao gerar nova nota: ' + (error?.message || 'Erro desconhecido'), 'erro');
        return null;
    }

    // { jaConfirmado }: o protótipo de Comunicação já perguntou no próprio botão.
    async function concluirRequisicao(id, { jaConfirmado = false } = {}) {
        if (!jaConfirmado && !(await confirmar('Deseja marcar esta requisição como comprada/concluída?'))) return;
        const { data, error } = await supabase.from('requisicoes_material').update({ status: 'Comprado' }).eq('id', id).select();
        if (!error && data) setRequisicoesMaterial(requisicoesMaterial.map(x => x.id === id ? data[0] : x));
    }

    async function concluirTarefa(id, { jaConfirmado = false } = {}) {
        const tarefa = tarefasInternas.find(t => t.id === id);
        if (!tarefa?.fixa && !jaConfirmado && !(await confirmar('Deseja marcar esta tarefa como concluída?'))) return;
        // O dia da conclusão fica gravado em toda tarefa: na rotina ele diz se a
        // de hoje já foi feita; nas outras, é a data que a lista de concluídas
        // mostra e filtra.
        //
        // A rotina pode ser feita mais de uma vez no dia: cada vez vira uma
        // linha em tarefas_conclusoes (dia, hora, quem), e ela continua
        // disponível para o próximo clique.
        if (tarefa?.fixa) {
            const { error: erroHist } = await supabase.from('tarefas_conclusoes').insert([{ tarefa_id: id, concluida_por: usuario?.nome || '' }]);
            if (erroHist && !semTabelaConclusoes(erroHist)) { avisar('Não deu para registrar a rotina: ' + erroHist.message, 'erro'); return; }
        }
        const payload = { status: 'Concluída', ultima_conclusao: obterDataAtual() };
        const { data, error } = await supabase.from('tarefas_internas').update(payload).eq('id', id).select();
        if (!error && data) setTarefasInternas(prev => prev.map(x => x.id === id ? data[0] : x));
    }
    // Antes de rodar supabase/tarefas_conclusoes_migration.sql a tabela não
    // existe: a rotina segue como sempre (só "feita hoje"), sem o histórico.
    const semTabelaConclusoes = e => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /tarefas_conclusoes/.test(e.message || ''));
    // "Desfazer" da rotina: tira a última vez de hoje. Se ainda sobrar outra
    // vez hoje, ela continua feita; senão, volta a pendente.
    async function reabrirTarefaFixa(id) {
        const hoje = obterDataAtual(), desdeHoje = `${hoje}T00:00:00-03:00`;
        let restam = 0;
        const { data: ultima, error: erroHist } = await supabase.from('tarefas_conclusoes').select('id')
            .eq('tarefa_id', id).gte('concluida_em', desdeHoje).order('concluida_em', { ascending: false }).limit(1);
        if (!erroHist && ultima?.[0]) {
            await supabase.from('tarefas_conclusoes').delete().eq('id', ultima[0].id);
            const { count } = await supabase.from('tarefas_conclusoes').select('id', { count: 'exact', head: true }).eq('tarefa_id', id).gte('concluida_em', desdeHoje);
            restam = count || 0;
        }
        const payload = restam ? { status: 'Concluída', ultima_conclusao: hoje } : { status: 'Pendente', ultima_conclusao: null };
        const { data, error } = await supabase.from('tarefas_internas').update(payload).eq('id', id).select();
        if (!error && data) setTarefasInternas(prev => prev.map(x => x.id === id ? data[0] : x));
    }
    async function resetarTarefasFixasDoDia(lista) {
        const hoje = obterDataAtual();
        const paraResetar = lista.filter(t => t.fixa && t.status === 'Concluída' && t.ultima_conclusao !== hoje);
        if (paraResetar.length === 0) return lista;
        const { data, error } = await supabase.from('tarefas_internas').update({ status: 'Pendente' }).in('id', paraResetar.map(t => t.id)).select();
        if (error || !data) return lista;
        return lista.map(t => data.find(d => d.id === t.id) || t);
    }

    async function concluirLink(id, { jaConfirmado = false } = {}) {
        if (!jaConfirmado && !(await confirmar('Deseja marcar este link como pago/concluído?'))) return;
        const { data, error } = await supabase.from('links_pagamento').update({ status: 'Pago' }).eq('id', id).select();
        if (!error && data) {
            setLinksPagamento(linksPagamento.map(x => x.id === id ? data[0] : x));
        }
    }

    async function imprimirOS(pedido) {
        setOrcamentoParaImprimir(null);
        setOsParaImprimir(pedido);

        // Busca a OS completa antes de imprimir: as telas que chamam daqui trazem
        // projeções diferentes (o Histórico, por exemplo, traz só o nome dos itens
        // para o resumo da tabela), e a impressão precisa de descrição e valor de
        // cada item. Uma consulta a mais numa ação rara, em troca de nunca
        // imprimir uma OS pela metade.
        const { data: completo } = await supabase
            .from('pedidos') .select('*, pedido_itens(*), pedido_pagamentos(*)') .eq('id', pedido.id)
            .maybeSingle();
        if (completo) setOsParaImprimir(prev => ({ ...completo, clienteInfo: prev?.clienteInfo }));

        // Pelo vínculo quando ele existe: com a empresa, o texto da O.S. ("Ana •
        // Papelaria") já não é o nome do cadastro. Sem vínculo (O.S. antigas),
        // pelo nome — ilike/trim pra não perder o telefone por causa de
        // maiúscula ou espaço divergente entre o nome no pedido e o cadastro atual.
        const { data } = pedido.cliente_id
            ? await supabase.from('clientes').select('*').eq('id', pedido.cliente_id).maybeSingle()
            : await supabase.from('clientes').select('*').ilike('nome', (pedido.cliente || '').trim()).limit(1).maybeSingle();
        if (data) {
            // flushSync força o React a aplicar e renderizar esse estado antes da
            // próxima linha — sem isso, window.print() captura o DOM antes do
            // telefone aparecer (o setState sozinho só agenda a renderização).
            flushSync(() => setOsParaImprimir(prev => ({...prev, clienteInfo: data})));
        }
        window.print();
    }

    const clientesFiltrados = clientes;

    // Os 5 produtos mais vendidos sobem na busca de produtos do modal. A soma
    // vinha dos itens da lista `pedidos`, que hoje guarda só as O.S. abertas;
    // aqui vêm só nome, produto e valor dos itens vendidos desde janeiro do ano
    // anterior, uma vez por sessão — a ordem dos mais vendidos não muda de uma
    // hora para outra.
    const [itensVendidos, setItensVendidos] = useState([]);
    useEffect(() => {
        if (!usuario?.id) return;
        let vivo = true;
        (async () => {
            // Os ids crescem com o tempo: a partir da primeira O.S. da janela,
            // `pedido_id` recorta os itens sem precisar trazer a O.S. junto.
            const { data: primeira } = await supabase.from('pedidos').select('id')
                .gte('data_pedido', dataDeCorteDaMemoria()).order('id', { ascending: true }).limit(1);
            if (!primeira?.length) return;
            let itens = [];
            for (let de = 0; ; de += 1000) {
                const { data, error } = await supabase.from('pedido_itens').select('nome, produto_id, valor_centavos')
                    .gte('pedido_id', primeira[0].id).order('id', { ascending: true }).range(de, de + 999);
                if (error || !data) break;
                itens = itens.concat(data);
                if (data.length < 1000) break;
            }
            if (vivo) setItensVendidos(itens);
        })();
        return () => { vivo = false; };
    }, [usuario?.id]);

    const vendasPorProduto = useMemo(() => {
        const mapa = {};
        itensVendidos.forEach(item => {
            const nomeLimpo = (item.nome || '').trim();
            const valorNum = centavosParaReais(item.valor_centavos);

            const prod = item.produto_id
                ? produtos.find(p => String(p.id) === String(item.produto_id))
                : produtos.find(prod => prod.nome.toLowerCase() === nomeLimpo.toLowerCase());

            const finalName = prod ? prod.nome : nomeLimpo;

            if (mapa[finalName]) mapa[finalName] += valorNum;
            else mapa[finalName] = valorNum;
        });
        return mapa;
    }, [itensVendidos, produtos]);

    const top5Produtos = useMemo(() => {
        return Object.entries(vendasPorProduto)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 5)
            .map(entry => entry[0]);
    }, [vendasPorProduto]);

    // Derivados memoizados: cada um entra numa fatia de contexto, então precisa
    // manter a identidade enquanto as fontes não mudarem — sem isso a fatia
    // invalidaria a cada renderização e a divisão por domínio não filtraria nada.
    const produtosFiltrados = useMemo(() => produtos.filter(p => contem(p.nome, semAcento(buscaProduto)) || p.id.toString().includes(buscaProduto)).sort((a, b) => {
        // Prioriza os top 5 vendidos se não houver busca ativa (ou mesmo se houver, os que sobrarem da busca ainda terão prioridade)
        const indexA = top5Produtos.indexOf(a.nome);
        const indexB = top5Produtos.indexOf(b.nome);

        if (indexA !== -1 && indexB !== -1) return indexA - indexB;
        if (indexA !== -1) return -1;
        if (indexB !== -1) return 1;

        // Se nenhum for top 5, mantém a ordenação original do catálogo
        return (a.ordem || 0) - (b.ordem || 0);
    }), [produtos, buscaProduto, top5Produtos]);

    // (Filtros locais de Clientes foram substituídos por busca no servidor e paginação)

    const produtosCatalogoFiltrados = useMemo(() => produtos.filter(p => {
        if (!buscaCadProdutos) return true;
        const termo = semAcento(buscaCadProdutos);
        return contem(p.nome, termo);
    }), [produtos, buscaCadProdutos]);
    const clientesPaginados = clientesCadastrados;
    const totalPaginasClientes = Math.ceil(totalClientesCad / itensPorPagina) || 1;

    // Filtros e paginação da aba Notas Fiscais
    const notasFiscaisAbaFiltro = useMemo(() => notasFiscais.filter(n => {
        const checkStatus = filtroNotas === 'pendentes' ? !n.concluido : n.concluido;
        if (!checkStatus) return false;
        if (!buscaNotaFiscal) return true;
        const termo = semAcento(buscaNotaFiscal);
        return contem(n.cliente, termo) || contem(n.razao_social, termo) || contem(n.cnpj, termo);
    }), [notasFiscais, filtroNotas, buscaNotaFiscal]);
    const notasFiscaisPaginadas = useMemo(() => notasFiscaisAbaFiltro.slice((paginaNotasFiscais - 1) * itensPorPagina, paginaNotasFiscais * itensPorPagina), [notasFiscaisAbaFiltro, paginaNotasFiscais]);
    const totalPaginasNotasFiscais = Math.ceil(notasFiscaisAbaFiltro.length / itensPorPagina) || 1;
    
    // === COMUNICAÇÃO INTERNA CRUD ===
    // Grava uma requisição (nova sem id) e devolve { ok, registro, erro }. O
    // modal de hoje e o do protótipo de Comunicação passam por aqui.
    async function gravarRequisicao(r) {
        const campos = { itens: r.itens || '', observacoes: r.observacoes || '', status: r.status || 'Pendente' };
        // As marcas da tela de Compras (supabase/compras_itens_migration.sql) só
        // vão quando vêm: o modal de hoje não as manda, e assim continua gravando
        // mesmo antes da migração.
        if ('urgente' in r) campos.urgente = !!r.urgente;
        if ('fornecedor_id' in r) campos.fornecedor_id = r.fornecedor_id || null;
        const { data, error } = r.id
            ? await supabase.from('requisicoes_material').update(campos).eq('id', r.id).select()
            : await supabase.from('requisicoes_material').insert([{ ...campos, criado_por: usuario?.nome || '' }]).select();
        if (error || !data?.[0]) return { ok: false, erro: error?.message || 'O banco não devolveu a requisição.' };
        setRequisicoesMaterial(prev => r.id ? prev.map(x => x.id === r.id ? data[0] : x) : [data[0], ...prev.filter(x => x.id !== data[0].id)]);
        return { ok: true, registro: data[0] };
    }
    // "Comprei": fecha os itens da lista de Compras e lança a conta a pagar de
    // uma vez, para a compra não ser digitada de novo no Financeiro. Devolve
    // { ok, conta, erro }.
    // - forma 'agora': pago na hora (PIX, dinheiro) → conta já paga, vencendo hoje;
    // - 'prazo' (boleto, a prazo) e 'cartao' (vence com a fatura) → a pagar;
    // - 'depois': o valor vem com a nota → conta a pagar com valor 0, que o
    //   Financeiro mostra como "valor a definir".
    // A conta é de Material, com o fornecedor (o mesmo que o modal de conta
    // exige para essa categoria) e os itens na descrição.
    async function comprarItens({ ids, fornecedorId, forma, valor, vencimento }) {
        const itens = requisicoesMaterial.filter(r => ids.includes(r.id) && r.status === 'Pendente');
        if (!itens.length) return { ok: false, erro: 'Esses itens já saíram da lista.' };
        const forn = fornecedores.find(f => f.id === fornecedorId);
        if (!forn) return { ok: false, erro: 'Escolha de onde foi comprado.' };
        const hoje = obterDataAtual();
        const nomes = itens.map(r => String(r.itens || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).join(', ')).join(', ');
        const conta = {
            descricao: `${forn.nome} · ${nomes}${forma === 'cartao' ? ' (cartão)' : ''}`.slice(0, 250),
            valor: forma === 'depois' ? 0 : Math.max(0, Math.round(valor || 0)),
            vencimento: forma === 'agora' ? hoje : vencimento,
            status: forma === 'agora' ? 'Pago' : 'Pendente',
            recorrente: false, recorrente_total_parcelas: null, recorrente_parcela_atual: 1,
            categoria: 'Material', fornecedor_id: forn.id,
        };
        const { data: criada, error: erroConta } = await supabase.from('contas_pagar').insert([conta]).select();
        if (erroConta || !criada?.[0]) return { ok: false, erro: 'Não deu para lançar a conta: ' + (erroConta?.message || 'o banco não devolveu a conta.') };
        setContasPagar(prev => [...prev, criada[0]]);
        const marca = { status: 'Comprado', conta_id: criada[0].id, comprado_em: hoje, comprado_por: usuario?.nome || '', fornecedor_id: forn.id };
        const { data: feitos, error: erroItens } = await supabase.from('requisicoes_material').update(marca).in('id', itens.map(r => r.id)).select();
        if (erroItens) return { ok: false, conta: criada[0], erro: 'A conta foi lançada, mas os itens não saíram da lista: ' + erroItens.message };
        setRequisicoesMaterial(prev => prev.map(r => feitos.find(f => f.id === r.id) || r));
        return { ok: true, conta: criada[0] };
    }
    const salvarRequisicao = async () => {
        const r = await gravarRequisicao(novaRequisicao);
        if (!r.ok) { console.error("Erro ao salvar requisicao:", r.erro); avisar('Falha ao salvar a requisição: ' + r.erro, 'erro'); return; }
        setModalRequisicaoAberto(false);
    };
    // { jaConfirmado }: o protótipo de Comunicação já perguntou no próprio botão.
    const excluirRequisicao = async (id, { jaConfirmado = false } = {}) => {
        if(jaConfirmado || await confirmar('Tem certeza que deseja excluir esta requisição?')) {
            const { error } = await supabase.from('requisicoes_material').delete().eq('id', id);
            if (!error) setRequisicoesMaterial(requisicoesMaterial.filter(r => r.id !== id));
        }
    };
    // Grava uma tarefa (nova sem id) e devolve { ok, registro, erro }.
    async function gravarTarefa(tarefa) {
        const campos = {
            titulo: tarefa.titulo || '', descricao: tarefa.descricao || '', responsavel: tarefa.responsavel || '',
            prazo: tarefa.prazo || null, status: tarefa.status || 'Pendente', fixa: !!tarefa.fixa,
        };
        // Concluir (ou reabrir) pela edição também marca (ou apaga) o dia da
        // conclusão, como o botão de concluir. A rotina cuida do dela à parte.
        if (!campos.fixa) {
            const antes = tarefa.id ? tarefasInternas.find(t => t.id === tarefa.id) : null;
            const estava = antes?.status === 'Concluída' && !antes?.fixa;
            if (campos.status === 'Concluída' && !estava) campos.ultima_conclusao = obterDataAtual();
            if (campos.status !== 'Concluída' && estava) campos.ultima_conclusao = null;
        }
        const { data, error } = tarefa.id
            ? await supabase.from('tarefas_internas').update(campos).eq('id', tarefa.id).select()
            : await supabase.from('tarefas_internas').insert([{ ...campos, criado_por: usuario?.nome || '' }]).select();
        if (error || !data?.[0]) return { ok: false, erro: error?.message || 'O banco não devolveu a tarefa.' };
        setTarefasInternas(prev => tarefa.id ? prev.map(x => x.id === tarefa.id ? data[0] : x) : [data[0], ...prev.filter(x => x.id !== data[0].id)]);
        return { ok: true, registro: data[0] };
    }
    const salvarTarefa = async () => {
        const r = await gravarTarefa(novaTarefa);
        if (!r.ok) { console.error("Erro ao salvar tarefa:", r.erro); avisar('Falha ao salvar a tarefa: ' + r.erro, 'erro'); return; }
        setModalTarefaAberto(false);
    };
    const excluirTarefa = async (id, { jaConfirmado = false } = {}) => {
        if(jaConfirmado || await confirmar('Tem certeza que deseja excluir esta tarefa?')) {
            const { error } = await supabase.from('tarefas_internas').delete().eq('id', id);
            if (!error) setTarefasInternas(tarefasInternas.filter(t => t.id !== id));
        }
    };
    // Grava um link de pagamento (novo sem id) e devolve { ok, registro, erro }.
    // `valor` em centavos (número); o modal de hoje manda o texto "1.234,56".
    async function gravarLink(link) {
        const valor = typeof link.valor === 'string' ? (link.valor ? paraCentavos(link.valor) : null) : (Number.isFinite(link.valor) ? Math.round(link.valor) : null);
        const campos = { titulo: link.titulo || '', cliente: link.cliente || '', link: link.link || '', valor, status: link.status || 'Ativo' };
        const { data, error } = link.id
            ? await supabase.from('links_pagamento').update(campos).eq('id', link.id).select()
            : await supabase.from('links_pagamento').insert([{ ...campos, criado_por: usuario?.nome || '' }]).select();
        if (error || !data?.[0]) return { ok: false, erro: error?.message || 'O banco não devolveu o link.' };
        setLinksPagamento(prev => link.id ? prev.map(x => x.id === link.id ? data[0] : x) : [data[0], ...prev.filter(x => x.id !== data[0].id)]);
        return { ok: true, registro: data[0] };
    }
    const salvarLink = async () => {
        const r = await gravarLink(novoLink);
        if (!r.ok) { console.error("Erro ao salvar link:", r.erro); avisar('Falha ao salvar o link: ' + r.erro, 'erro'); return; }
        setModalLinkAberto(false);
    };
    const excluirLink = async (id, { jaConfirmado = false } = {}) => {
        if(jaConfirmado || await confirmar('Tem certeza que deseja excluir este link?')) {
            const { error } = await supabase.from('links_pagamento').delete().eq('id', id);
            if (!error) setLinksPagamento(linksPagamento.filter(l => l.id !== id));
        }
    };

    // Filtro Produção Aprimorado (Sem data e buscando em MultiSelect)
    const pedidosProducaoAtivos = useMemo(() => pedidos.filter(p => {
        const statusPermitido = STATUSES_PRODUCAO.includes(p.status);
        if (!statusPermitido) return false;

        const termo = semAcento(buscaProducaoText);
        const matchTermo = !termo ||
            contem(p.cliente, termo) ||
            (p.id && p.id.toString().includes(termo)) ||
            contem(p.responsavel, termo);

        return matchTermo;
    }), [pedidos, buscaProducaoText]);

    // (Filtros locais do Histórico foram substituídos por busca no servidor e paginação)

    const opcoesStatusPermitidas = useMemo(() => isOperador ? [...STATUSES_PRODUCAO, 'Concluído', 'Abandonado'] : [...STATUSES_PRODUCAO, ...STATUSES_FINALIZADOS], [isOperador]);
    const isModalTrancado = (pedidoEmEdicao && pedidoEmEdicao.status === 'Finalizado' && isOperador) ? true : false;

    // A segunda assinatura de tempo real ("system-alerts") foi absorvida pelo
    // canal único acima. Ela terminava num curinga — { event: '*', schema:
    // 'public' } → carregarDados() — que fazia QUALQUER alteração em QUALQUER
    // tabela varrer as 13 tabelas do sistema, e uma edição de O.S. varrer duas
    // vezes (o tratador de `pedidos` chamava a mesma função). Hoje cada evento
    // atualiza apenas a lista a que pertence, a partir do próprio payload.

    // === IDENTIDADE ESTÁVEL DAS FUNÇÕES PUBLICADAS ===
    // Sem useCallback, cada função era recriada a cada renderização e invalidava
    // o contexto inteiro. Em vez de embrulhar ~70 funções uma a uma (cada qual
    // com sua lista de dependências), todas passam por um wrapper de identidade
    // fixa que, na hora da chamada, delega para a versão da renderização mais
    // recente via ref — identidade nunca muda e não existe closure velha.
    // (isClienteProblema fica de fora de propósito: é lida durante o render —
    // ver comentário na declaração dela.)
    const acoesRef = useRef(null);
    acoesRef.current = {
        entrarComoDemo, efetuarLogin, logout, toggleDarkMode, vincularGoogle, desvincularGoogle,
        bloquearTela, desbloquearTela, desbloquearComGoogle, liberarTela,
        removerToast, avisar, confirmar, resolverConfirm, abrirContextMenu, fecharContextMenu,
        abrirChat, nomeDoUsuarioChat, enviarMensagemChat, excluirMensagemChat,
        carregarDados, atualizarCampoInline, atualizarItemConcluido,
        atualizarPagamentoBoleto, concluirBoletoContasReceber, buscarOutrasOSAbertasDoCliente, registrarPagamentoLoteOutrasOS, removerPagamentoLote,
        fecharModalOS, abrirEdicao, adicionarItemAoCarrinho, removerItemDoCarrinho, salvarEdicaoItemCarrinho,
        salvarOS, gravarOS, duplicarOS, imprimirOS, criarCliente, criarProduto,
        salvarOrcamentoPre, excluirOrcamentoPre, gravarOrcamentoPre, apagarOrcamentoPre, salvarOrcamentoFormalizado, gravarOrcamento, baixarPDFOrcamento,
        abrirEdicaoOrcamento, transformarEmOS, excluirOrcamentoFormalizado,
        abrirEdicaoCliente, salvarCliente,
        abrirEdicaoProduto, salvarProduto, atualizarCatalogoProdutos, excluirProduto, duplicarProduto,
        handleDragStartProduto, handleDropProduto, reordenarProduto, duplicarFornecedor,
        abrirEdicaoUsuario, salvarUsuario,
        salvarConta, excluirConta, concluirConta, duplicarConta, gravarConta, pagarConta, mudarSituacaoEmpresa,
        salvarEmpresaFaturamento, excluirEmpresaFaturamento,
        salvarNotaFiscal, gravarNotaFiscal, concluirNotaFiscal, marcarNotaConcluida, duplicarNotaFiscal, reabrirNotaFiscal, excluirNotaFiscal,
        salvarRequisicao, excluirRequisicao, concluirRequisicao,
        salvarTarefa, excluirTarefa, concluirTarefa, reabrirTarefaFixa,
        salvarLink, excluirLink, concluirLink,
        gravarRequisicao, gravarTarefa, gravarLink, gravarCliente, gravarProduto, gravarFornecedor, gravarUsuario,
        comprarItens,
    };
    const [acoes] = useState(() => {
        const estaveis = {};
        for (const nome of Object.keys(acoesRef.current)) {
            estaveis[nome] = (...args) => acoesRef.current[nome](...args);
        }
        return estaveis;
    });

    // === FATIAS DE CONTEXTO (uma por domínio) ===
    // Setters de useState têm identidade estável por natureza e `acoes` também,
    // então as dependências de cada fatia são só os estados/derivados dela.
    const sessaoValue = useMemo(() => ({
        isAdmin, isOperador, isDemo,
        usuario, setUsuario, usuariosSistema, setUsuariosSistema,
        googleVinculado, loginInput, setLoginInput, senhaInput, setSenhaInput, erroLogin, setErroLogin,
        darkMode, setDarkMode,
        entrarComoDemo: acoes.entrarComoDemo, efetuarLogin: acoes.efetuarLogin, logout: acoes.logout,
        toggleDarkMode: acoes.toggleDarkMode, vincularGoogle: acoes.vincularGoogle, desvincularGoogle: acoes.desvincularGoogle,
        telaBloqueada, bloquearTela: acoes.bloquearTela, desbloquearTela: acoes.desbloquearTela,
        desbloquearComGoogle: acoes.desbloquearComGoogle, liberarTela: acoes.liberarTela,
    }), [acoes, isAdmin, isOperador, isDemo, usuario, usuariosSistema, googleVinculado, loginInput, senhaInput, erroLogin, darkMode, telaBloqueada]);

    const uiValue = useMemo(() => ({
        toasts, pendingConfirm,
        contextMenu, modalAlertasAberto, setModalAlertasAberto,
        calculadoraAtiva, setCalculadoraAtiva,
        pendencias: pendencias.pendencias,
        pendenciasUrgentes: pendencias.urgentes,
        pendenciasPorDestino: pendencias.porDestino,
        pendenciaGravidade: pendencias.gravidadeGeral,
        resumoDeEntrada: pendencias.resumoDeEntrada,
        fecharResumoDeEntrada: pendencias.fecharResumoDeEntrada,
        removerToast: acoes.removerToast, avisar: acoes.avisar, confirmar: acoes.confirmar,
        resolverConfirm: acoes.resolverConfirm, abrirContextMenu: acoes.abrirContextMenu,
        fecharContextMenu: acoes.fecharContextMenu, carregarDados: acoes.carregarDados,
    }), [acoes, toasts, pendingConfirm, contextMenu, modalAlertasAberto, calculadoraAtiva, pendencias]);

    const chatValue = useMemo(() => ({
        chatAberto, setChatAberto, chatMensagens, chatNaoLidas, enviandoChat,
        abrirChat: acoes.abrirChat, nomeDoUsuarioChat: acoes.nomeDoUsuarioChat,
        enviarMensagemChat: acoes.enviarMensagemChat, excluirMensagemChat: acoes.excluirMensagemChat,
    }), [acoes, chatAberto, chatMensagens, chatNaoLidas, enviandoChat]);

    const pedidosValue = useMemo(() => ({
        pedidos, setPedidos, itensPorPagina,
        dadosCarregados, historicoCarregado,
        abaOS, setAbaOS, buscaHistoricoText, setBuscaHistoricoText,
        paginaHistorico, setPaginaHistorico, pedidosHistorico, setPedidosHistorico,
        totalPedidosHistorico, setTotalPedidosHistorico, ordenacaoHistoricoOS, setOrdenacaoHistoricoOS,
        triggerRealtime, setTriggerRealtime,
        dataFiltroInicio, setDataFiltroInicio, dataFiltroFim, setDataFiltroFim,
        buscaProducaoText, setBuscaProducaoText, pedidosProducaoAtivos,
        vendasPorProduto, top5Produtos,
        abaVendas, setAbaVendas, produtosSelecionadosGrafico, setProdutosSelecionadosGrafico,
        osParaImprimir, setOsParaImprimir, orcamentoParaImprimir, setOrcamentoParaImprimir,
        // Aqui (e não na fatia do modal) para telas como a Produção abrirem o
        // modal sem assinarem o estado de digitação dele.
        setModalAberto, setPedidoEmEdicao, opcoesStatusPermitidas,
        atualizarCampoInline: acoes.atualizarCampoInline, atualizarItemConcluido: acoes.atualizarItemConcluido,
        abrirEdicao: acoes.abrirEdicao, duplicarOS: acoes.duplicarOS, imprimirOS: acoes.imprimirOS,
        // O novo modal de O.S. (NovaOSPorCima) grava por aqui, sem o estado do
        // modal de hoje; o pagamento em lote e o cadastro rápido de cliente e
        // de produto vão junto, para ele não assinar outras fatias por isso.
        gravarOS: acoes.gravarOS, buscarOutrasOSAbertasDoCliente: acoes.buscarOutrasOSAbertasDoCliente,
        registrarPagamentoLoteOutrasOS: acoes.registrarPagamentoLoteOutrasOS,
        removerPagamentoLote: acoes.removerPagamentoLote,
        criarCliente: acoes.criarCliente, criarProduto: acoes.criarProduto,
    }), [acoes, pedidos, dadosCarregados, historicoCarregado, abaOS, buscaHistoricoText, paginaHistorico, pedidosHistorico, totalPedidosHistorico,
        ordenacaoHistoricoOS, triggerRealtime, dataFiltroInicio, dataFiltroFim, buscaProducaoText,
        pedidosProducaoAtivos, vendasPorProduto, top5Produtos, abaVendas, produtosSelecionadosGrafico,
        osParaImprimir, orcamentoParaImprimir, opcoesStatusPermitidas]);

    const osModalValue = useMemo(() => ({
        modalAberto, salvandoOS, setSalvandoOS, pedidoEmEdicao,
        itensPedido, setItensPedido, itemAtual, setItemAtual,
        buscaCliente, setBuscaCliente, clienteSelecionadoInfo, setClienteSelecionadoInfo,
        clienteDropdownAberto, setClienteDropdownAberto,
        buscaProduto, setBuscaProduto, produtoDropdownAberto, setProdutoDropdownAberto,
        pagamentosPedido, setPagamentosPedido, novoPagamento, setNovoPagamento,
        outrasOSAbertas, novoPedido, setNovoPedido,
        produtosFiltrados, isModalTrancado,
        fecharModalOS: acoes.fecharModalOS, adicionarItemAoCarrinho: acoes.adicionarItemAoCarrinho,
        removerItemDoCarrinho: acoes.removerItemDoCarrinho, salvarEdicaoItemCarrinho: acoes.salvarEdicaoItemCarrinho,
        salvarOS: acoes.salvarOS, registrarPagamentoLoteOutrasOS: acoes.registrarPagamentoLoteOutrasOS,
        buscarOutrasOSAbertasDoCliente: acoes.buscarOutrasOSAbertasDoCliente,
    }), [acoes, modalAberto, salvandoOS, pedidoEmEdicao, itensPedido, itemAtual, buscaCliente,
        clienteSelecionadoInfo, clienteDropdownAberto, buscaProduto, produtoDropdownAberto,
        pagamentosPedido, novoPagamento, outrasOSAbertas, novoPedido, produtosFiltrados, isModalTrancado]);

    const orcamentosValue = useMemo(() => ({
        abaOrcamentos, setAbaOrcamentos,
        orcamentosFormalizados, setOrcamentosFormalizados,
        orcamentosPreProntos, setOrcamentosPreProntos,
        modalOrcamentoPreAberto, setModalOrcamentoPreAberto, novoOrcamentoPre, setNovoOrcamentoPre,
        modalOrcamentoFormalizadoAberto, setModalOrcamentoFormalizadoAberto,
        orcamentoFormalizadoEmEdicao, setOrcamentoFormalizadoEmEdicao,
        salvarOrcamentoPre: acoes.salvarOrcamentoPre, excluirOrcamentoPre: acoes.excluirOrcamentoPre,
        gravarOrcamentoPre: acoes.gravarOrcamentoPre, apagarOrcamentoPre: acoes.apagarOrcamentoPre,
        salvarOrcamentoFormalizado: acoes.salvarOrcamentoFormalizado, gravarOrcamento: acoes.gravarOrcamento, baixarPDFOrcamento: acoes.baixarPDFOrcamento,
        abrirEdicaoOrcamento: acoes.abrirEdicaoOrcamento, transformarEmOS: acoes.transformarEmOS,
        excluirOrcamentoFormalizado: acoes.excluirOrcamentoFormalizado,
    }), [acoes, abaOrcamentos, orcamentosFormalizados, orcamentosPreProntos, modalOrcamentoPreAberto,
        novoOrcamentoPre, modalOrcamentoFormalizadoAberto, orcamentoFormalizadoEmEdicao]);

    const clientesValue = useMemo(() => ({
        clientes, setClientes, clientesFiltrados, clientesPaginados, clientesCadCarregados, totalPaginasClientes,
        paginaClientes, setPaginaClientes, letraFiltroCliente, setLetraFiltroCliente,
        buscaCadClientes, setBuscaCadClientes,
        modalClienteAberto, setModalClienteAberto, salvandoCliente, setSalvandoCliente,
        novoCliente, setNovoCliente, isClienteProblema,
        abrirEdicaoCliente: acoes.abrirEdicaoCliente, salvarCliente: acoes.salvarCliente, gravarCliente: acoes.gravarCliente,
    }), [acoes, clientes, clientesPaginados, clientesCadCarregados, totalPaginasClientes, paginaClientes, letraFiltroCliente,
        buscaCadClientes, modalClienteAberto, salvandoCliente, novoCliente, isClienteProblema]);

    const cadastrosValue = useMemo(() => ({
        produtos, setProdutos, draggedProdutoIndex, setDraggedProdutoIndex,
        buscaCadProdutos, setBuscaCadProdutos, produtosCatalogoFiltrados,
        modalProdutoAberto, setModalProdutoAberto, salvandoProduto, setSalvandoProduto,
        novoProduto, setNovoProduto,
        fornecedores, setFornecedores, fornecedoresTerceirizacaoNomes,
        modalFornecedorAberto, setModalFornecedorAberto, novoFornecedor, setNovoFornecedor,
        abaCadastros, setAbaCadastros,
        modalUsuarioAberto, setModalUsuarioAberto, novoUsuario, setNovoUsuario,
        abrirEdicaoProduto: acoes.abrirEdicaoProduto, salvarProduto: acoes.salvarProduto,
        atualizarCatalogoProdutos: acoes.atualizarCatalogoProdutos, excluirProduto: acoes.excluirProduto,
        duplicarProduto: acoes.duplicarProduto, handleDragStartProduto: acoes.handleDragStartProduto,
        handleDropProduto: acoes.handleDropProduto, reordenarProduto: acoes.reordenarProduto, duplicarFornecedor: acoes.duplicarFornecedor,
        abrirEdicaoUsuario: acoes.abrirEdicaoUsuario, salvarUsuario: acoes.salvarUsuario,
        gravarProduto: acoes.gravarProduto, gravarFornecedor: acoes.gravarFornecedor, gravarUsuario: acoes.gravarUsuario,
    }), [acoes, produtos, draggedProdutoIndex, buscaCadProdutos, produtosCatalogoFiltrados,
        modalProdutoAberto, salvandoProduto, novoProduto, fornecedores, fornecedoresTerceirizacaoNomes,
        modalFornecedorAberto, novoFornecedor, abaCadastros, modalUsuarioAberto, novoUsuario]);

    const notasFiscaisValue = useMemo(() => ({
        notasFiscais, setNotasFiscais, dadosCarregados, filtroNotas, setFiltroNotas,
        buscaNotaFiscal, setBuscaNotaFiscal, paginaNotasFiscais, setPaginaNotasFiscais,
        modalNotaFiscalAberto, setModalNotaFiscalAberto, notaFiscalEmEdicao, setNotaFiscalEmEdicao,
        salvandoNotaFiscal, setSalvandoNotaFiscal,
        notasFiscaisAbaFiltro, notasFiscaisPaginadas, totalPaginasNotasFiscais,
        salvarNotaFiscal: acoes.salvarNotaFiscal, concluirNotaFiscal: acoes.concluirNotaFiscal,
        marcarNotaConcluida: acoes.marcarNotaConcluida, gravarNotaFiscal: acoes.gravarNotaFiscal,
        duplicarNotaFiscal: acoes.duplicarNotaFiscal, reabrirNotaFiscal: acoes.reabrirNotaFiscal,
        excluirNotaFiscal: acoes.excluirNotaFiscal,
    }), [acoes, notasFiscais, dadosCarregados, filtroNotas, buscaNotaFiscal, paginaNotasFiscais, modalNotaFiscalAberto,
        notaFiscalEmEdicao, salvandoNotaFiscal, notasFiscaisAbaFiltro, notasFiscaisPaginadas, totalPaginasNotasFiscais]);

    const financeiroValue = useMemo(() => ({
        abaFinanceiro, setAbaFinanceiro,
        contasPagar, setContasPagar, modalContaAberto, setModalContaAberto,
        novaConta, setNovaConta, salvandoConta, setSalvandoConta,
        empresasFaturamento, setEmpresasFaturamento,
        modalEmpresaFaturamentoAberto, setModalEmpresaFaturamentoAberto,
        novaEmpresaFaturamento, setNovaEmpresaFaturamento, salvandoEmpresa, setSalvandoEmpresa,
        mesContasPagar, setMesContasPagar,
        dataFiltroContasReceberInicio, setDataFiltroContasReceberInicio, dataFiltroContasReceberFim, setDataFiltroContasReceberFim,
        dataFiltroBoletosInicio, setDataFiltroBoletosInicio, dataFiltroBoletosFim, setDataFiltroBoletosFim,
        pedidosSaldoDevedor, pedidosBoleto,
        dadosCarregados, carregandoContasReceber, carregandoBoletos,
        salvarConta: acoes.salvarConta, excluirConta: acoes.excluirConta, concluirConta: acoes.concluirConta,
        gravarConta: acoes.gravarConta, pagarConta: acoes.pagarConta, mudarSituacaoEmpresa: acoes.mudarSituacaoEmpresa,
        duplicarConta: acoes.duplicarConta, salvarEmpresaFaturamento: acoes.salvarEmpresaFaturamento,
        excluirEmpresaFaturamento: acoes.excluirEmpresaFaturamento,
        atualizarPagamentoBoleto: acoes.atualizarPagamentoBoleto,
        concluirBoletoContasReceber: acoes.concluirBoletoContasReceber,
    }), [acoes, abaFinanceiro, contasPagar, modalContaAberto, novaConta, salvandoConta,
        empresasFaturamento, modalEmpresaFaturamentoAberto, novaEmpresaFaturamento, salvandoEmpresa,
        mesContasPagar, dataFiltroContasReceberInicio, dataFiltroContasReceberFim,
        dataFiltroBoletosInicio, dataFiltroBoletosFim, pedidosSaldoDevedor, pedidosBoleto,
        dadosCarregados, carregandoContasReceber, carregandoBoletos]);

    const comunicacaoValue = useMemo(() => ({
        abaComunicacao, setAbaComunicacao,
        requisicoesMaterial, setRequisicoesMaterial,
        tarefasInternas, setTarefasInternas,
        linksPagamento, setLinksPagamento,
        modalRequisicaoAberto, setModalRequisicaoAberto, novaRequisicao, setNovaRequisicao,
        modalTarefaAberto, setModalTarefaAberto, novaTarefa, setNovaTarefa,
        modalLinkAberto, setModalLinkAberto, novoLink, setNovoLink,
        salvarRequisicao: acoes.salvarRequisicao, excluirRequisicao: acoes.excluirRequisicao,
        concluirRequisicao: acoes.concluirRequisicao,
        salvarTarefa: acoes.salvarTarefa, excluirTarefa: acoes.excluirTarefa,
        concluirTarefa: acoes.concluirTarefa, reabrirTarefaFixa: acoes.reabrirTarefaFixa,
        salvarLink: acoes.salvarLink, excluirLink: acoes.excluirLink, concluirLink: acoes.concluirLink,
        gravarRequisicao: acoes.gravarRequisicao, gravarTarefa: acoes.gravarTarefa, gravarLink: acoes.gravarLink,
        comprarItens: acoes.comprarItens,
    }), [acoes, abaComunicacao, requisicoesMaterial, tarefasInternas, linksPagamento,
        modalRequisicaoAberto, novaRequisicao, modalTarefaAberto, novaTarefa, modalLinkAberto, novoLink]);

    // ==== TELA DE LOGIN ====
    if (!usuario) {
        // Sessão ainda sendo restaurada (F5 já logado, volta do redirect do
        // Google): splash neutra em vez de piscar a tela de login. É também o
        // que fica no HTML pré-renderizado. O nome escrito, e não a imagem do
        // site, pelo mesmo motivo da barra: não depende de outro servidor.
        if (restaurandoSessao) {
            return (
                <div className="flex flex-col min-h-screen items-center justify-center gap-5 bg-fundo select-none">
                    <span className="text-3xl font-black tracking-[-0.02em]"><span className="text-brand">BERLIM</span> <span className="text-brand-azul">Gráfica</span></span>
                    <LogoCarregando texto="Abrindo o sistema" />
                </div>
            );
        }
        return (
            <TelaEntrada
                loginInput={loginInput} setLoginInput={setLoginInput}
                senhaInput={senhaInput} setSenhaInput={setSenhaInput}
                erroLogin={erroLogin} setErroLogin={setErroLogin} entrando={entrando}
                efetuarLogin={efetuarLogin} entrarComGoogle={entrarComGoogle} entrarComoDemo={entrarComoDemo}
                darkMode={darkMode} toggleDarkMode={toggleDarkMode}
            />
        );
    }

    return (
        <SessaoContext.Provider value={sessaoValue}>
        <UiContext.Provider value={uiValue}>
        <ChatContext.Provider value={chatValue}>
        <ClientesContext.Provider value={clientesValue}>
        <CadastrosContext.Provider value={cadastrosValue}>
        <PedidosContext.Provider value={pedidosValue}>
        <OsModalContext.Provider value={osModalValue}>
        <OrcamentosContext.Provider value={orcamentosValue}>
        <NotasFiscaisContext.Provider value={notasFiscaisValue}>
        <FinanceiroContext.Provider value={financeiroValue}>
        <ComunicacaoContext.Provider value={comunicacaoValue}>
            {children}
        </ComunicacaoContext.Provider>
        </FinanceiroContext.Provider>
        </NotasFiscaisContext.Provider>
        </OrcamentosContext.Provider>
        </OsModalContext.Provider>
        </PedidosContext.Provider>
        </CadastrosContext.Provider>
        </ClientesContext.Provider>
        </ChatContext.Provider>
        </UiContext.Provider>
        </SessaoContext.Provider>
    );
};

// Camada de compatibilidade: devolve a fusão de todas as fatias, no mesmo
// formato do contexto único antigo. Quem usa este hook re-renderiza quando
// QUALQUER fatia muda (comportamento igual ao de antes da divisão) — telas
// migradas trocam por usePedidos()/useFinanceiro()/useClientes()/etc. e
// passam a re-renderizar só quando a própria fatia mudar.
export const useAppContext = () => {
    const sessao = useContext(SessaoContext);
    const ui = useContext(UiContext);
    const chat = useContext(ChatContext);
    const clientes = useContext(ClientesContext);
    const cadastros = useContext(CadastrosContext);
    const pedidos = useContext(PedidosContext);
    const osModal = useContext(OsModalContext);
    const orcamentos = useContext(OrcamentosContext);
    const notasFiscais = useContext(NotasFiscaisContext);
    const financeiro = useContext(FinanceiroContext);
    const comunicacao = useContext(ComunicacaoContext);
    return useMemo(() => ({
        ...sessao, ...ui, ...chat, ...clientes, ...cadastros, ...pedidos,
        ...osModal, ...orcamentos, ...notasFiscais, ...financeiro, ...comunicacao,
    }), [sessao, ui, chat, clientes, cadastros, pedidos, osModal, orcamentos, notasFiscais, financeiro, comunicacao]);
};
