import { supabase } from '@/lib/supabaseClient';

// As notas fiscais já concluídas, por período (dia em que o cliente pediu a
// nota), filtradas no banco. As pendentes a tela tira da memória: são poucas e
// o sistema já as usa nos alertas. O histórico de concluídas só cresce, e não
// precisa vir inteiro para ninguém.

const CAMPOS = 'id, cliente, razao_social, cnpj, contato, forma_envio, tipo_nota, servico_feito, valor_pago, observacoes, observacao_cliente, forma_pagamento, forma_transporte, endereco, created_at, concluido';
// O dia do pedido é o de Brasília: created_at é um instante, e às 22h de lá já
// é o dia seguinte em UTC.
const FUSO = '-03:00';

export async function buscarNotasConcluidas({ de, ate } = {}) {
    let q = supabase.from('notas_fiscais').select(CAMPOS, { count: 'exact' }).eq('concluido', true);
    if (de) q = q.gte('created_at', `${de}T00:00:00${FUSO}`);
    if (ate) q = q.lte('created_at', `${ate}T23:59:59.999${FUSO}`);
    const { data, count, error } = await q.order('created_at', { ascending: false }).limit(500);
    if (error) return { erro: error };
    return { lista: data || [], total: count ?? (data || []).length };
}

// Procura nas concluídas de todos os tempos, pelo nome, razão social ou CNPJ:
// para achar um cliente antigo sem baixar o histórico inteiro. O filtro é no
// banco e volta no máximo LIMITE_PROCURA (as mais recentes).
export const LIMITE_PROCURA = 100;
export async function procurarNotasConcluidas(termo) {
    // Vírgula, parênteses e curingas mudariam o sentido do filtro: saem.
    const t = String(termo || '').replace(/[%*,()\\]/g, ' ').trim().slice(0, 60);
    if (t.length < 2) return { lista: [] };
    const conds = [`cliente.ilike.*${t}*`, `razao_social.ilike.*${t}*`];
    // CNPJ digitado só com números acha o gravado com pontos e barra.
    const dig = t.replace(/\D/g, '');
    if (dig.length >= 3) conds.push(`cnpj.ilike.*${dig.split('').join('*')}*`);
    const { data, error } = await supabase.from('notas_fiscais').select(CAMPOS).eq('concluido', true)
        .or(conds.join(',')).order('created_at', { ascending: false }).limit(LIMITE_PROCURA);
    if (error) return { erro: error };
    return { lista: data || [] };
}

// Uma nota pelo id, para quando ela não está na memória do sistema (que
// carrega no máximo as 1.000 mais recentes).
export async function buscarNotaPorId(id) {
    const { data, error } = await supabase.from('notas_fiscais').select('*').eq('id', id).maybeSingle();
    if (error) return { erro: error };
    return { nota: data };
}
