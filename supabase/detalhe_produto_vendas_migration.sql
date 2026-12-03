-- ----------------------------------------------------------------------------
-- O resumo de um produto na nova tela de Vendas (aba Produtos), aberto na
-- própria linha da lista.
--
-- Só roda quando alguém abre um produto: um produto, um período, uma chamada.
-- O gráfico por mês NÃO vem daqui: metricas_vendas já manda a série de 12 meses
-- de todos os produtos, e a tela usa a que tem na memória.
--
-- O produto é o mesmo "rótulo" do ranking de metricas_vendas (itens_periodo):
-- o nome do catálogo pelo vínculo (produto_id); sem vínculo, o primeiro do
-- catálogo que casa pelo nome; senão o texto digitado. Para não varrer o
-- catálogo item a item, primeiro separa os candidatos (ligados a um produto com
-- esse nome ou digitados com o mesmo texto, sem caixa) e só neles confere o
-- rótulo exato — o resultado bate com a linha do ranking.
--
-- Devolve, em centavos:
--   centavos, itens, os, clientes (com cadastro), com_desconto (itens vendidos
--   abaixo do valor de antes do desconto), anterior_centavos (o mesmo produto
--   no período de comparação, quando a tela manda um), tabela_centavos (preço
--   base do catálogo), locais (onde os itens foram produzidos), clientes_top
--   (os 3 que mais compraram no período) e balcao (vendas sem cadastro).
--
-- Local de produção: o do item; item antigo sem local usa o da O.S. quando ela
-- tem um local só; senão "Sem local".
--
-- security invoker (padrão): a RLS de pedidos e itens continua valendo.
-- ----------------------------------------------------------------------------

create or replace function public.detalhe_produto_vendas(
    p_produto text,
    p_inicio date,
    p_fim date,
    p_ant_inicio date default null,
    p_ant_fim date default null
)
returns jsonb
language sql
stable
set search_path = public
as $$
with
ids_catalogo as (
    select id from public.produtos where nome = p_produto
),
candidatos as (
    select i.pedido_id, i.produto_id, i.nome, i.valor_centavos, i.valor_original_centavos, i.local_producao
    from public.pedido_itens i
    where i.produto_id in (select id from ids_catalogo)
       or (i.produto_id is null and lower(trim(i.nome)) = lower(trim(p_produto)))
),
itens as (
    select c.*, p.data_pedido, p.cliente, p.cliente_id, p.local_producao as local_pedido
    from candidatos c
    join public.pedidos p on p.id = c.pedido_id
    left join public.produtos pr_id on pr_id.id = c.produto_id
    left join lateral (
        select pr.nome from public.produtos pr
        where c.produto_id is null and lower(pr.nome) = lower(trim(c.nome))
        order by pr.ordem nulls last, pr.id
        limit 1
    ) pr_nome on true
    where p.status not in ('Cancelado', 'Cancelada')
      -- só o período e o de comparação: o resto do histórico não entra na conta
      and (p.data_pedido between p_inicio and p_fim
           or (p_ant_inicio is not null and p_ant_fim is not null and p.data_pedido between p_ant_inicio and p_ant_fim))
      and coalesce(pr_id.nome, pr_nome.nome, trim(c.nome)) = p_produto
),
periodo as (
    select * from itens where data_pedido between p_inicio and p_fim
),
resumo as (
    select coalesce(sum(valor_centavos), 0)::bigint as centavos,
           count(*)::int as itens,
           count(distinct pedido_id)::int as os,
           count(distinct cliente_id)::int as clientes,
           count(*) filter (where valor_original_centavos > valor_centavos)::int as com_desconto
    from periodo
),
anterior as (
    select coalesce(sum(valor_centavos), 0)::bigint as centavos
    from itens
    where p_ant_inicio is not null and p_ant_fim is not null
      and data_pedido between p_ant_inicio and p_ant_fim
),
locais as (
    select coalesce(
               nullif(trim(local_producao), ''),
               case when position(',' in coalesce(local_pedido, '')) = 0 then nullif(trim(local_pedido), '') end,
               'Sem local'
           ) as onde,
           sum(valor_centavos)::bigint as centavos
    from periodo
    group by 1
),
por_cliente as (
    select cliente_id,
           (array_agg(cliente order by pedido_id desc))[1] as rotulo,
           sum(valor_centavos)::bigint as centavos,
           count(distinct pedido_id)::int as os
    from periodo
    where cliente_id is not null
    group by cliente_id
),
top_clientes as (
    select * from por_cliente order by centavos desc, cliente_id limit 3
),
balcao as (
    select coalesce(sum(valor_centavos), 0)::bigint as centavos,
           count(distinct pedido_id)::int as os
    from periodo
    where cliente_id is null
)
select jsonb_build_object(
    'centavos', r.centavos,
    'itens', r.itens,
    'os', r.os,
    'clientes', r.clientes,
    'com_desconto', r.com_desconto,
    'anterior_centavos', case when p_ant_inicio is null or p_ant_fim is null then null else (select centavos from anterior) end,
    'tabela_centavos', (select pr.preco_base from public.produtos pr where pr.nome = p_produto order by pr.ordem nulls last, pr.id limit 1),
    'locais', coalesce((select jsonb_agg(jsonb_build_object('local', onde, 'centavos', centavos) order by centavos desc, onde) from locais), '[]'::jsonb),
    'clientes_top', coalesce((select jsonb_agg(jsonb_build_object('cliente_id', cliente_id, 'rotulo', rotulo, 'centavos', centavos, 'os', os) order by centavos desc, cliente_id) from top_clientes), '[]'::jsonb),
    'balcao', (select jsonb_build_object('centavos', centavos, 'os', os) from balcao)
)
from resumo r;
$$;

grant execute on function public.detalhe_produto_vendas(text, date, date, date, date) to authenticated;
