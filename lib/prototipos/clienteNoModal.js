import { supabase } from '@/lib/supabaseClient';
import { rotuloCliente } from '@/lib/utils/formatters';

// Editar o cliente de dentro do modal novo de O.S. e do de orçamento
// (public/prototipos/novaos.html, aberto por NovaOSPorCima e OrcamentoPorCima).
// O modal pede por mensagem e quem o abriu responde por aqui:
//   carregar-cliente → o cadastro inteiro do cliente, lido agora (a busca do
//                      modal só traz nome e telefone)
//   editar-cliente   → grava pelo gravarCliente do sistema (o mesmo da tela de
//                      Clientes): WhatsApp repetido volta com erro, e mudar o
//                      nome ou a empresa atualiza as O.S. e os orçamentos dele
// Devolve true quando a mensagem era de cliente (e já foi respondida).
export function responderCliente(d, { responder, gravarCliente, avisar, comoCliente }) {
    if (d.tipo === 'carregar-cliente' && Number.isInteger(d.id)) {
        supabase.from('clientes').select('*').eq('id', d.id).maybeSingle().then(({ data, error }) => {
            if (error || !data) return responder(d.n, { erro: 'Não foi possível abrir o cadastro deste cliente.' });
            responder(d.n, { cliente: {
                id: data.id, nome: data.nome || '', empresa: data.empresa || '', telefone: data.telefone || '',
                email: data.email || '', observacoes: data.observacoes || '', cliente_problema: !!data.cliente_problema,
                rotulo: rotuloCliente(data),
            } });
        });
        return true;
    }
    if (d.tipo === 'editar-cliente' && Number.isInteger(d.dados?.id)) {
        const c = d.dados;
        gravarCliente({
            id: c.id, nome: String(c.nome || '').trim(), empresa: c.empresa || '', telefone: c.telefone || '',
            email: c.email || '', observacoes: c.observacoes || '', cliente_problema: !!c.cliente_problema,
            empresaAntes: c.empresaAntes || '', rotuloAntes: c.rotuloAntes || '',
        }).then(r => {
            if (!r.ok) { avisar(r.erro || 'Não foi possível salvar o cliente.', 'erro'); return responder(d.n, { erro: r.erro }); }
            if (r.aviso) avisar(r.aviso, 'erro');
            responder(d.n, { cliente: comoCliente(r.registro) });
        });
        return true;
    }
    return false;
}
