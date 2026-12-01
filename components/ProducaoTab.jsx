"use client";
import { useRef, useState, useLayoutEffect } from 'react';
import { useSessao } from '@/context/SessaoContext';
import { useUi } from '@/context/UiContext';
import { usePedidos } from '@/context/PedidosContext';
import { useClientes } from '@/context/ClientesContext';
import Icon from '@/components/Icon';
import Tooltip from '@/components/Tooltip';
import { STATUSES_PRODUCAO, obterCorFundoStatus, obterCorContornoPrazo, obterCorSeloPrazo, obterCorSeloHora, formatarHoraPrazo } from '@/lib/utils/constants';
import { mascararCliente, formatarDataExibicao } from '@/lib/utils/formatters';
import { usePreferencia, gravarPreferencia } from '@/lib/utils/preferenciaLocal';
import { CustomDatePicker } from '@/components/ui/DatePicker';
import { InlineDropdown, MultiSelectDropdown } from '@/components/ui/Dropdown';
import { ItensChecklist } from '@/components/ItensChecklist';
import { ChipNome } from '@/components/ui/ChipNome';
import { TabelaCartoes } from '@/components/ui/TabelaCartoes';
import { BarraAcoes } from '@/components/ui/BarraAcoes';

// A aprovação da arte (o botão "Arte Aprovada" de cada linha) está escondida: a
// equipe não usa mais. O campo continua no banco ("aprovado"); para voltar, true.
const MOSTRAR_APROVACAO = false;


// Anima a linha que trocou de posição na tabela (ex: mudou de status e foi pra
// outro grupo, ou reordenou por prazo). Técnica FLIP: mede a posição de cada
// linha, e se ela mudou desde a última medição, aplica um deslocamento
// instantâneo (sem transição) que a "volta" pro lugar antigo e, no frame
// seguinte, anima até a posição real via transform.
// Importante: só remede quando `ordem` (a sequência de IDs renderizada)
// realmente muda — nunca a cada render — senão qualquer coisa que cause um
// re-render (abrir um dropdown, rolar a página, digitar na busca) é
// interpretada como "todas as linhas se moveram" e a tela inteira treme.
function useAnimacaoLinhas(ordem) {
    const nodesRef = useRef({});
    const posicoesRef = useRef({});

    const registrarLinha = (id) => (node) => {
        if (node) nodesRef.current[id] = node;
        else delete nodesRef.current[id];
    };

    useLayoutEffect(() => {
        const posicoesAnteriores = posicoesRef.current;
        const novasPosicoes = {};
        const alteracoes = [];

        Object.entries(nodesRef.current).forEach(([id, node]) => {
            // Posição absoluta no documento (soma o scroll), pra não confundir
            // "a página rolou" com "a linha mudou de lugar".
            const top = node.getBoundingClientRect().top + window.scrollY;
            novasPosicoes[id] = top;
            const anterior = posicoesAnteriores[id];
            if (anterior !== undefined && Math.abs(anterior - top) > 1) {
                alteracoes.push({ node, delta: anterior - top });
            }
        });

        if (alteracoes.length > 0) {
            alteracoes.forEach(({ node, delta }) => {
                node.style.transition = 'none';
                node.style.transform = `translateY(${delta}px)`;
            });
            alteracoes[0].node.getBoundingClientRect();
            requestAnimationFrame(() => {
                alteracoes.forEach(({ node }) => {
                    node.style.transition = 'transform 350ms ease';
                    node.style.transform = '';
                    const limparTransicao = () => { node.style.transition = ''; node.removeEventListener('transitionend', limparTransicao); };
                    node.addEventListener('transitionend', limparTransicao);
                });
            });
        }

        posicoesRef.current = novasPosicoes;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ordem]);

    return registrarLinha;
}

// Por pessoa e por aparelho: o celular de quem anda pela produção e o
// computador do balcão podem querer coisas diferentes.
const CHAVE_VISAO = 'producao_visao_celular';

export default function ProducaoTab() {
    const { isDemo, usuariosSistema } = useSessao();
    const { confirmar, abrirContextMenu, avisar } = useUi();
    const { buscaProducaoText, setBuscaProducaoText, setPedidoEmEdicao, setModalAberto, pedidosProducaoAtivos, dadosCarregados, opcoesStatusPermitidas, abrirEdicao, atualizarCampoInline, imprimirOS, duplicarOS } = usePedidos();
    const { isClienteProblema } = useClientes();
    const nomesResponsaveis = usuariosSistema.filter(u => u.nivel !== 'demo').map(u => u.nome);

    const gruposStatus = STATUSES_PRODUCAO
        .map(status => ({
            status,
            pedidos: pedidosProducaoAtivos
                .filter(p => p.status === status)
                .sort((a, b) => {
                    if (!a.prazo) return 1;
                    if (!b.prazo) return -1;
                    // No mesmo dia, quem tem horário limite vem antes, pela hora.
                    return a.prazo.localeCompare(b.prazo) || (a.prazo_hora || '99').localeCompare(b.prazo_hora || '99');
                }),
        }))
        .filter(g => g.pedidos.length > 0);

    const ordemLinhas = gruposStatus.flatMap(g => g.pedidos.map(p => p.id)).join(',');
    const registrarLinha = useAnimacaoLinhas(ordemLinhas);

    // A visão compacta do celular: linha de duas alturas no lugar do cartão.
    // O padrão é compacto porque foi para isso que ela existe — o pedido da loja
    // era justamente que o cartão inteiro ocupava a tela e obrigava a rolar muito.
    const compacto = usePreferencia(CHAVE_VISAO, 'compacto') !== 'cartao';
    const alternarVisao = () => gravarPreferencia(CHAVE_VISAO, compacto ? 'cartao' : 'compacto');

    const [recolhidos, setRecolhidos] = useState(() => new Set());

    // As etapas recolhidas NÃO são guardadas, de propósito: abrir a tela de manhã
    // e achar "Produzir" fechado, sem lembrar que foi você que fechou ontem,
    // parece O.S. sumida. Toda abertura começa com tudo aberto.
    const alternarGrupo = (status) => {
        setRecolhidos(atual => {
            const novo = new Set(atual);
            if (novo.has(status)) novo.delete(status);
            else novo.add(status);
            return novo;
        });
    };

    const tudoRecolhido = gruposStatus.length > 0 && gruposStatus.every(g => recolhidos.has(g.status));
    const alternarTodos = () => setRecolhidos(tudoRecolhido ? new Set() : new Set(gruposStatus.map(g => g.status)));

    const handleAtualizarCampo = async (id, campo, valor) => {
        if (campo === 'status' && valor === 'Concluído') {
            if (!(await confirmar("Deseja realmente concluir esta OS?"))) {
                return;
            }
        }
        atualizarCampoInline(id, campo, valor);
    };

    // Selo do horário limite: só existe quando a O.S. tem hora. A cor avisa no
    // dia do prazo (âmbar faltando 2h, vermelho quando passou).
    const seloHora = (p, className = '') => p.prazo && p.prazo_hora ? (
        <span title="Horário limite" className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-micro font-bold tabular-nums whitespace-nowrap ${obterCorSeloHora(p.prazo, p.prazo_hora, p.status)} ${className}`}>
            <Icon name="clock" className="w-3 h-3" />até {formatarHoraPrazo(p.prazo_hora)}
        </span>
    ) : null;

    // O seletor de responsável — na coluna Resp. ou, na tabela muito estreita,
    // embaixo do prazo.
    const seletorResponsavel = (p) => (
        <MultiSelectDropdown value={p.responsavel} options={nomesResponsaveis} onChange={(val) => handleAtualizarCampo(p.id, 'responsavel', val)} className="w-full bg-sutil border border-borda rounded px-2.5 py-1.5 text-mini outline-none hover:border-brand" />
    );

    // Os locais de produção de uma O.S. em chips — na tabela embaixo do nome do
    // cliente, no cartão do celular na linha "Local". Sem local gravado, é a
    // própria Berlim.
    const chipsDoLocal = (p) => (p.local_producao || 'Berlim').split(',').map(s => s.trim()).filter(Boolean).map(local => (
        <ChipNome key={local} nome={local} variante="contorno" />
    ));

    const montarItensContexto = (p) => [
        { label: 'Editar O.S.', icon: 'edit-3', onClick: () => abrirEdicao(p) },
        { label: 'Duplicar O.S.', icon: 'layers', onClick: () => duplicarOS(p) },
        { label: 'Imprimir', icon: 'printer', onClick: () => imprimirOS(p) },
        { label: 'Copiar linha', icon: 'copy', onClick: () => {
            const linha = [`#${p.id}`, formatarDataExibicao(p.prazo), p.responsavel || '', mascararCliente(p.cliente, isDemo), p.status].join('\t');
            navigator.clipboard.writeText(linha);
            avisar('Linha copiada!', 'sucesso');
        }},
        { label: 'Marcar Concluído', icon: 'check-circle', divisorAntes: true, onClick: () => handleAtualizarCampo(p.id, 'status', 'Concluído') },
    ];

    return (
        <>
            { (
                    <main className="flex-1 p-6 lg:p-10 mx-auto w-full flex flex-col min-h-[calc(100vh-60px)]">
                        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-end gap-4 mb-6 border-b border-borda-fraca pb-6 shrink-0">
                            <div className="flex items-start justify-between gap-3 w-full lg:w-auto">
                                <div>
                                    <h1 className="text-2xl lg:text-3xl font-black text-tinta tracking-tight">Produção</h1>
                                    <p className="text-corpo text-tinta-suave mt-1">Gerencie a esteira de pedidos ativos.</p>
                                </div>
                                {/* Fecha todas as etapas de uma vez. Fica aqui, e não na barra
                                    de baixo, porque lá ficaria encostado no botão de visão — um
                                    muda o tamanho do cartão, o outro esconde etapa, e dois
                                    botões parecidos lado a lado trocam de dedo. */}
                                {gruposStatus.length > 0 && (
                                    <button
                                        type="button"
                                        onClick={alternarTodos}
                                        aria-pressed={tudoRecolhido}
                                        className={`lg:hidden shrink-0 flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-micro font-semibold uppercase tracking-wide transition ${
                                            tudoRecolhido
                                                ? 'border-brand text-brand bg-brand/5'
                                                : 'border-borda text-tinta-suave bg-sutil active:bg-realce'
                                        }`}
                                    >
                                        <Icon name={tudoRecolhido ? 'unfold-vertical' : 'fold-vertical'} className="w-3.5 h-3.5" />
                                        {tudoRecolhido ? 'Abrir' : 'Minimizar'}
                                    </button>
                                )}
                            </div>
                            <div className="hidden lg:flex flex-wrap items-center gap-3 w-full lg:w-auto">
                                <div className="relative flex-1 min-w-[300px]">
                                    <Icon name="search" className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" />
                                    <input type="text" value={buscaProducaoText} onChange={e => setBuscaProducaoText(e.target.value)} placeholder="Pesquisar por cliente, OS ou responsável..." className="w-full bg-superficie border border-borda rounded-md pl-9 pr-9 py-2 text-corpo outline-none focus:border-brand transition dark:text-[#EDEDED]" />
                                    {buscaProducaoText && (
                                        <Tooltip label="Limpar Busca" className="absolute right-2.5 top-1/2 -translate-y-1/2">
                                            <button type="button" onClick={() => setBuscaProducaoText('')} aria-label="Limpar Busca" className="text-gray-400 hover:text-brand transition"><Icon name="x" className="w-4 h-4" /></button>
                                        </Tooltip>
                                    )}
                                </div>
                                <button onClick={() => { setPedidoEmEdicao(null); setModalAberto(true); }} className="bg-brand hover:bg-brandHover text-white px-4 py-2 text-corpo rounded-md font-semibold shadow-sm transition flex items-center gap-2"><Icon name="plus" /> Nova O.S.</button>
                            </div>
                        </div>

                        <div className="flex-1 bg-superficie rounded border border-borda">
                            {/* Uma definição de colunas, dois desenhos — ver
                                components/ui/TabelaCartoes.jsx. Os grupos por status
                                viram faixa na tabela e título acima dos cartões.

                                A `faixa` repete a cor do cabeçalho do grupo de
                                propósito: o título rola para fora da tela, e sem o
                                filete o cartão perde, no meio de uma lista longa, a
                                única marca de qual etapa ele é. */}
                            <TabelaCartoes
                                grupos={gruposStatus.map(g => ({
                                    chave: g.status,
                                    classeCabecalho: obterCorFundoStatus(g.status),
                                    itens: g.pedidos,
                                    cabecalho: (
                                        <>
                                            {g.status} — <span className="text-white/70">{g.pedidos.length} {g.pedidos.length === 1 ? 'pedido' : 'pedidos'}</span>
                                        </>
                                    ),
                                }))}
                                chave={p => p.id}
                                faixa={p => obterCorFundoStatus(p.status)}
                                refDaLinha={p => registrarLinha(p.id)}
                                compacto={compacto}
                                recolhidos={recolhidos}
                                aoAlternarGrupo={alternarGrupo}
                                carregando={!dadosCarregados}
                                vazio={<span className="text-gray-500 italic">Nenhuma OS encontrada.</span>}
                                aoContextMenu={(p, e) => abrirContextMenu(e, montarItensContexto(p))}
                                // CABER NA TELA DE UM NOTEBOOK
                                // A tabela pedia 1.384px e, num notebook de 1366px com o
                                // menu lateral aberto, sobram uns 1.030 — a direita (status,
                                // local, concluir) só aparecia com zoom de 80% ou rolando até
                                // o fim da página para achar a barra de rolagem. Três
                                // escolhas fazem caber sem esconder dado:
                                //
                                // - Título e célula com o mesmo respiro (px-3). O título tinha
                                //   px-6 e, nas colunas estreitas, era ele que ditava a
                                //   largura: "CONCLUIR" alargava a coluna de um botão só.
                                //   As colunas de conteúdo fixo usam w-px: ficam do tamanho
                                //   do que mostram, e o resto vai para o Serviço (w-full).
                                // - Concluir entra em Ações: uma coluna a menos, e o botão
                                //   continua protegido pela confirmação.
                                // - Local embaixo do nome do cliente, e não em coluna própria
                                //   — a equipe preferiu assim depois de ver as duas formas.
                                // - O resto se adapta à largura da TABELA (container query, ver
                                //   TabelaCartoes), que é o que importa, e não a da janela: ela
                                //   muda com o menu aberto ou recolhido e com o zoom. Abaixo de
                                //   64rem (notebook de 1280px com o menu aberto, zoom alto) o
                                //   Resp. desce para baixo do prazo.
                                colunas={[
                                    {
                                        papel: 'titulo',
                                        titulo: 'ID',
                                        thClassName: 'px-3 py-4 w-px text-center',
                                        tdClassName: 'px-3 py-3 font-medium text-tinta-fraca text-center whitespace-nowrap',
                                        celula: p => <button type="button" onClick={() => abrirEdicao(p)} className="hover:text-brand transition">#{p.id}</button>,
                                    },
                                    {
                                        papel: 'bloco',
                                        titulo: <>Prazo<span className="hidden @max-[64rem]:inline"> / Resp.</span></>,
                                        rotuloCartao: 'Prazo',
                                        thClassName: 'px-3 py-4 w-px text-center whitespace-nowrap',
                                        tdClassName: 'px-3 py-3',
                                        celula: p => (
                                            <>
                                                <CustomDatePicker value={p.prazo || ''} onChange={val => handleAtualizarCampo(p.id, 'prazo', val)} placeholder="Definir prazo..." className={`w-full bg-gray-50 dark:bg-darkElevated border-2 ${obterCorContornoPrazo(p.prazo, p.status)} rounded px-2.5 py-1.5 text-mini outline-none hover:border-brand transition text-gray-700 dark:text-[#EDEDED]`} />
                                                {seloHora(p) && <div className="mt-1.5">{seloHora(p)}</div>}
                                                {/* Tabela muito estreita (notebook pequeno com o menu
                                                    aberto, ou zoom alto): o responsável desce para baixo
                                                    do prazo e a coluna dele some. A linha cresce um
                                                    pouco, mas nada sai da tela. Só na tabela — no cartão
                                                    não há container e o responsável segue no bloco dele. */}
                                                <div className="hidden @max-[64rem]:block mt-1.5">{seletorResponsavel(p)}</div>
                                            </>
                                        ),
                                        // Na linha compacta o prazo é selo, não seletor: dia e mês
                                        // bastam para decidir se aquela O.S. é a de agora, e o ano
                                        // só ocuparia espaço. Para trocar a data, abre a O.S.
                                        compacto: 'direita',
                                        celulaCompacta: p => (
                                            <span className="inline-flex flex-col items-end gap-1">
                                                <span className={`inline-block px-1.5 py-0.5 rounded text-micro font-bold tabular-nums ${obterCorSeloPrazo(p.prazo, p.status)}`}>
                                                    {p.prazo ? formatarDataExibicao(p.prazo).slice(0, 5) : '—'}
                                                </span>
                                                {seloHora(p)}
                                            </span>
                                        ),
                                    },
                                    {
                                        papel: 'bloco',
                                        titulo: 'Resp.',
                                        thClassName: 'px-3 py-4 w-px text-center @max-[64rem]:hidden',
                                        tdClassName: 'px-3 py-3 @max-[64rem]:hidden',
                                        celula: p => seletorResponsavel(p),
                                    },
                                    {
                                        papel: 'subtitulo',
                                        titulo: 'Cliente',
                                        thClassName: 'px-3 py-4 text-left',
                                        tdClassName: 'px-3 py-3 font-semibold max-w-[10rem] @min-[76rem]:max-w-[13rem]',
                                        celula: p => (
                                            <div className="min-w-0">
                                                <div className={`flex items-center gap-1.5 min-w-0 ${isClienteProblema(p.cliente, p.cliente_id) ? 'text-perigo' : 'text-tinta'}`}>
                                                    <span className="truncate">{mascararCliente(p.cliente, isDemo)}</span>
                                                    {isClienteProblema(p.cliente, p.cliente_id) && <Icon name="alert-triangle" className="w-3.5 h-3.5 text-red-500 shrink-0" title="Cliente Problema" />}
                                                </div>
                                                {/* O local da O.S., embaixo do cliente. Só na tabela
                                                    (lg:flex): no celular a mesma célula é o título do
                                                    cartão e da linha compacta, e lá o local tem lugar
                                                    próprio — a linha "Local" do cartão. */}
                                                <div className="hidden lg:flex flex-wrap gap-1 mt-1 font-normal">{chipsDoLocal(p)}</div>
                                            </div>
                                        ),
                                    },
                                    {
                                        papel: 'bloco',
                                        titulo: 'Serviço',
                                        thClassName: 'px-3 py-4 w-full text-left',
                                        tdClassName: 'px-3 py-3 text-tinta font-medium',
                                        celula: p => <ItensChecklist pedido={p} />,
                                        compacto: 'corpo',
                                        celulaCompacta: p => <ItensChecklist pedido={p} compacto />,
                                    },
                                    {
                                        papel: 'acoes',
                                        titulo: 'Ações',
                                        thClassName: 'px-3 py-4 w-px text-center',
                                        tdClassName: 'px-3 py-3',
                                        celula: p => (
                                            <div className="flex items-center justify-center gap-1">
                                                {MOSTRAR_APROVACAO && (
                                                <Tooltip label="Arte Aprovada">
                                                    <button type="button" onClick={() => handleAtualizarCampo(p.id, 'aprovado', !p.aprovado)} aria-label="Arte Aprovada" className={`p-2 rounded transition ${p.aprovado ? 'text-white bg-blue-500 dark:bg-blue-600 hover:bg-blue-600 dark:hover:bg-blue-700' : 'text-gray-300 dark:text-gray-600 hover:text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-900/30'}`}>
                                                        <Icon name="thumbs-up" className="w-4 h-4" />
                                                    </button>
                                                </Tooltip>
                                                )}
                                                <Tooltip label="Pronto para Entrega">
                                                    <button type="button" onClick={() => handleAtualizarCampo(p.id, 'entrega', !p.entrega)} aria-label="Pronto para Entrega" className={`p-2 rounded transition ${p.entrega ? 'text-white bg-orange-500 dark:bg-orange-600 hover:bg-orange-600 dark:hover:bg-orange-700' : 'text-gray-300 dark:text-gray-600 hover:text-orange-500 hover:bg-orange-50 dark:hover:bg-orange-900/30'}`}>
                                                        <Icon name="package" className="w-4 h-4" />
                                                    </button>
                                                </Tooltip>
                                                {/* Um fio separa o concluir dos dois marcadores: eles
                                                    ligam e desligam, ele encerra a O.S. */}
                                                <span aria-hidden="true" className="w-px h-5 bg-borda mx-0.5" />
                                                <Tooltip label="Marcar como Concluído">
                                                    <button type="button" onClick={() => handleAtualizarCampo(p.id, 'status', 'Concluído')} aria-label="Marcar como Concluído" className="p-1.5 text-sucesso hover:bg-emerald-50 dark:hover:bg-emerald-900/30 transition rounded">
                                                        <Icon name="check-circle" className="w-5 h-5" />
                                                    </button>
                                                </Tooltip>
                                            </div>
                                        ),
                                    },
                                    {
                                        papel: 'bloco',
                                        titulo: 'Status',
                                        thClassName: 'px-3 py-4 w-px text-center',
                                        tdClassName: 'px-3 py-3',
                                        // Largura fixa: sem ela a coluna teria a largura do status
                                        // mais longo ("Desenvolvimento de Arte"). Os três status
                                        // longos cortam com reticências na tabela estreita — o nome
                                        // inteiro está no título do grupo, logo acima, e ao passar o
                                        // mouse. Com espaço, o seletor alarga e mostra tudo. As
                                        // duas larguras são regras de container, que só valem na
                                        // tabela: no cartão do celular fica o w-full.
                                        celula: p => <InlineDropdown value={p.status} options={opcoesStatusPermitidas} onChange={(val) => handleAtualizarCampo(p.id, 'status', val)} className="w-full @max-[76rem]:w-[8.75rem] @min-[76rem]:w-[11.5rem] bg-sutil border border-borda rounded px-2.5 py-1.5 text-mini outline-none hover:border-brand" />,
                                    },
                                    {
                                        // Só no cartão do celular: na tabela o local já está
                                        // embaixo do nome do cliente.
                                        titulo: 'Local',
                                        soCartao: true,
                                        celula: p => (
                                            <div className="flex items-center justify-end flex-wrap gap-1">
                                                {chipsDoLocal(p)}
                                            </div>
                                        ),
                                    },
                                ]}
                            />
                        </div>
                        {/* No celular os mesmos controles do topo viram rodapé fixo: lá em cima
                            eles roubam altura da lista e somem assim que a pessoa rola. */}
                        <BarraAcoes
                            acoes={[
                                {
                                    id: 'buscar', icone: 'search', rotulo: 'Buscar',
                                    ativo: !!buscaProducaoText,
                                    conteudo: (
                                        <div className="relative">
                                            <Icon name="search" className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" />
                                            <input
                                                type="text"
                                                autoFocus
                                                value={buscaProducaoText}
                                                onChange={e => setBuscaProducaoText(e.target.value)}
                                                placeholder="Cliente, O.S. ou responsável..."
                                                className="w-full bg-elevado border border-borda rounded-md pl-9 pr-9 py-2 text-corpo outline-none focus:border-brand transition dark:text-[#EDEDED]"
                                            />
                                            {buscaProducaoText && (
                                                <button type="button" onClick={() => setBuscaProducaoText('')} aria-label="Limpar Busca" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-brand transition">
                                                    <Icon name="x" className="w-4 h-4" />
                                                </button>
                                            )}
                                        </div>
                                    ),
                                },
                                {
                                    id: 'visao', icone: 'grid', rotulo: compacto ? 'Expandir' : 'Compactar',
                                    ativo: !compacto,
                                    aoClicar: alternarVisao,
                                },
                                {
                                    id: 'nova', icone: 'plus', rotulo: 'Nova O.S.', destaque: true,
                                    aoClicar: () => { setPedidoEmEdicao(null); setModalAberto(true); },
                                },
                            ]}
                        />
                    </main>
                )}

        </>
    );
}
