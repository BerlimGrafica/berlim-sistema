-- ============================================================================
-- Berlim Sistema — quem vai para o fim da lista de responsáveis.
-- Rode este arquivo no SQL Editor do Supabase. É seguro rodar de novo.
--
-- A equipe aparece em ordem alfabética em todo lugar que escolhe responsável
-- (modais de O.S., Produção, tarefas, Comunicação). Quem quase nunca é
-- escolhido pode ir para o fim da lista com esta coluna ligada: o sistema
-- ordena os outros em ordem alfabética e depois estes, também em ordem
-- alfabética (context/AppContext.jsx, porEquipe).
--
-- Todo mundo começa desligado. Para ligar para alguém, depois de rodar:
--   update public.profiles set fim_da_lista = true where nome = '<nome>';
-- e para desligar, o mesmo com false.
--
-- Nada a fazer em RLS: profiles_admin_write já cobre a coluna nova.
-- ============================================================================

alter table public.profiles add column if not exists fim_da_lista boolean not null default false;

comment on column public.profiles.fim_da_lista is
  'Aparece no fim da lista de responsáveis (quase nunca é escolhido). Padrão: não.';
