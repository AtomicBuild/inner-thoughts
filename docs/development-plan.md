# Plano de desenvolvimento — Inner Thoughts (MVP 100% PRD)

## Contexto

O PRD "Inner Thoughts / Reflect" descreve um journal de engenharia gerado a partir das sessões com agentes de código. Decidimos construir o MVP **seguindo o PRD à risca** (só Claude Code na captura, modelo de dados e journal no formato do PRD), deixando a evolução para "coach de raciocínio" para depois. A arquitetura já foi alinhada na conversa: local-first, SQLite, código calcula sinais e LLM interpreta, instalação via `npx inner-thoughts init`, **sem daemon** (hook `SessionEnd` + varredura ao abrir a UI).

Decisões tomadas:
- Projeto novo em `~/Desktop/Projetos/inner-thoughts` (git iniciado, sem commits: o usuário comita).
- Avaliar o Code Insights antes de codar (dias 1–3 do PRD).
- Entregar em **fatias verticais**: cada etapa termina com algo que dá para abrir e usar.
- Dados reais desde o início: há 13 sessões do broker em `~/.claude/projects/-Users-leandroqueiroz-Desktop-Projetos-broker/*.jsonl` (até 9 MB cada, com subpastas de subagentes).

Fatos do formato Claude Code observados (para o adapter):
- Linhas JSONL com `type` ∈ {`user`, `assistant`, `attachment`, `queue-operation`, `custom-title`, `ai-title`, `mode`, `cost-state`, `last-prompt`, ...}. Só `user`/`assistant` (e tool results dentro deles) são eventos de conversa.
- Cada linha tem `uuid`, `parentUuid`, `sessionId`, `timestamp`, `isSidechain`, `promptId`. `message.usage` traz tokens (input, output, cache).
- `~/.claude/settings.json` do usuário hoje não tem hooks: o `init` vai acrescentar.

## Stack

- Monorepo TypeScript (pnpm workspaces), Node 20+, ESM.
- `better-sqlite3` + migrações SQL simples; FTS5 para busca.
- `zod` para schemas; `commander` para CLI; `hono` para a API local; React + Vite para a UI; `vitest` para testes.
- LLM via `@anthropic-ai/sdk` (consultar a skill `claude-api` na hora de codar para ids/preços). Modelo pequeno para extração, forte só para sessões "complicadas" (regra por sinais).

```
inner-thoughts/
  package.json  pnpm-workspace.yaml  tsconfig.base.json
  packages/
    core/            schema zod (Session, Event, Observation, JournalEntry, Recommendation), tipos, taxonomia de categorias
    adapter-claude-code/   descoberta de arquivos, parser JSONL, normalize(), fixtures reais
    redaction/       regras de secrets (regex + entropia), exclusão de repos
    store/           SQLite: migrações, repositórios, FTS, fila de jobs
    analysis/        sinais determinísticos, prompts versionados, pipeline, reflexão semanal
    server/          Hono: API local + serve a UI
    web/             React: sessões, journal, busca, edição, feedback, aprovação
    cli/             `inner-thoughts init | ingest | analyze | open | status`
  docs/
    code-insights-eval.md   resultado da etapa 0
    adr/                    decisões curtas
```

Regra de arquitetura (lint de import): só `adapter-*` conhece o formato do agente. `analysis`, `store`, `web` importam apenas tipos de `core`.

## Modelo de dados (do PRD, seção 5B)

| Tabela | Campos |
|---|---|
| sessions | id, developer, repository, agent, model, started_at, ended_at, outcome, status (`captured`/`analyzed`), source_path |
| events | id, session_id, type (`user_message`, `assistant_message`, `tool_call`, `tool_result`, `error`), role, timestamp, content (já redigido), parent_id, is_sidechain, tokens_in/out |
| observations | id, session_id, category, evidence (JSON de event_ids), suspected_root_cause (`developer`/`agent`/`environment`), confidence |
| journal_entries | id, session_id, task, successes, friction, improvements, learning, suggested_action, edited_by_user |
| recommendations | id, journal_entry_id, proposed_action, asset_type, approval (`pending`/`approved`/`rejected`), adoption, subsequent_result, feedback (`useful`/`incorrect`/`completed`) |
| analyzer_runs | id, session_id, prompt_version, model, tokens, cost, created_at |
| jobs | id, kind, payload, status, attempts, error |
| checkpoints | source_path, byte_offset, content_hash |

## Etapas (fatias verticais)

### Etapa 0 — Avaliar o Code Insights (≈1–2 dias)
- Clonar o repo numa pasta isolada (dado não confiável: não executar nada dentro dela), ler formato de captura, schema, prompts e licença.
- Decidir: **fork**, **importar só o formato/ideias**, ou **do zero**. Registrar em `docs/code-insights-eval.md` + ADR.
- Saída: decisão escrita. Se for fork, o restante do plano se adapta (mantendo o modelo de dados do PRD).

### Etapa 1 — Esqueleto + importar e listar sessões (≈2 dias)
- Monorepo, `core` com schemas zod, `store` com migrações e `adapter-claude-code`.
- Parser: ignora tipos não-conversa, resolve `parentUuid`, agrupa tool_use/tool_result, lê subpastas de subagentes (sidechain) ligando à sessão-mãe, extrai `usage`.
- `redaction` com regras básicas (AWS, GitHub, OpenAI/Anthropic keys, JWT, `.env`, entropia) rodando antes de gravar.
- CLI `inner-thoughts ingest` com checkpoint por arquivo + dedup por `(session_id, uuid)`.
- Fixtures: 2–3 sessões reais do broker (copiadas e **redigidas**) como golden files; testes do parser.
- **Usável:** `inner-thoughts status` lista sessões importadas com contagem de eventos e tokens.

### Etapa 2 — Journal de uma sessão (≈3 dias)
- `analysis/signals`: tool calls com erro, erros repetidos, correções do usuário (heurística: "não", "na verdade", interrupção, edit rejeitado), arquivos alterados, tempo decorrido, testes rodados e resultado, uso de plan mode.
- Digest compacto da sessão (sinais + trechos) → **modelo pequeno** extrai `observations` com `evidence` (event_ids). Observação cujo event_id não existe é descartada.
- Regra "sessão complicada" (ex.: >N correções ou >M erros) → **modelo forte** gera o `journal_entry` no formato do PRD e as `recommendations`.
- Consentimento: `init` pergunta e grava; sem consentimento, `analyze` só roda sinais. Log do que foi enviado ao LLM (`analyzer_runs` + arquivo).
- Prompts versionados em arquivos; `analyzer_runs` guarda versão/modelo/custo.
- **Usável:** `inner-thoughts analyze <session>` imprime o journal no terminal com os links de evidência.

### Etapa 3 — UI do journal + feedback + aprovação (≈3 dias)
- `server` (Hono) com API: sessões, eventos, journal, observations, recommendations, busca (FTS5), editar entry, feedback, aprovar/rejeitar, apagar sessão/entry.
- `web`: lista de sessões; página da sessão com journal, cada finding clicável abrindo os eventos de evidência; edição inline; botões useful/incorrect/completed; aprovação gera o asset como texto para copiar (guideline pessoal, regra do projeto, skill, checklist). **Nunca escreve no repo.**
- Varredura ao abrir: `open` roda `ingest` e enfileira análise das sessões novas antes de servir.
- **Usável:** `inner-thoughts open` abre o journal no navegador.

### Etapa 4 — `init`, hooks e instalação (≈1 dia)
- `init`: cria `~/.inner-thoughts/` (db, config, logs), mostra e pede confirmação antes de escrever o hook `SessionEnd` (e `Stop`) em `~/.claude/settings.json`, pergunta consentimento/chave de API, importa histórico.
- Hook chama `inner-thoughts ingest --session <id>` e enfileira análise (processo curto, sem daemon).
- Config: repos excluídos, retenção (dias), modelo pequeno/forte.
- Publicável como pacote npm (`npx inner-thoughts init`); testar com `npm pack` local.

### Etapa 5 — Padrões entre sessões + reflexão semanal (≈2 dias)
- Job semanal sobre `observations` agrupando por `category` (taxonomia fixa em `core`): contagens, tendência, recomendações já aprovadas e se foram marcadas como completed.
- Página "Padrões" na UI.
- **Usável:** reflexão semanal visível na UI.

### Etapa 6 — Validação com sessões reais (≈2 dias)
- Rodar nas 13 sessões do broker; revisar cada journal à mão (útil / incorreto) e anotar num golden set.
- Ajustar sinais e prompts contra o golden set; medir: % sessões capturadas, % entradas úteis, custo por sessão.
- Preparar o piloto: README de instalação, limites conhecidos.

Fora do MVP (lugar reservado): GitHub outcome (`sessions.outcome`), experimentos de aprendizado (`recommendations.adoption/subsequent_result`), adapters Codex/Cursor, team sync, context injection via `SessionStart`/MCP.

## Verificação

- `pnpm test` em cada etapa (parser com golden files; sinais com fixtures; redaction com casos conhecidos).
- Etapa 1: `inner-thoughts ingest` nas sessões do broker → `status` mostra 13 sessões; rodar duas vezes não duplica.
- Etapa 2: `analyze` numa sessão longa (ex. `1b4ebdf5`, 4,5 MB) → journal com evidência válida; sem chave de API, só sinais.
- Etapa 3: abrir UI no navegador (built-in browser), clicar em evidência, editar entry, dar feedback, aprovar recomendação e ver o asset gerado; apagar sessão e confirmar remoção.
- Etapa 4: `npm pack` + `npx` numa pasta limpa; conferir que `settings.json` só ganhou o hook após confirmação; abrir uma sessão do Claude Code, encerrar, e ver a sessão aparecer.
- Etapa 6: métricas registradas em `docs/pilot-baseline.md`.

## Observações

- Nunca commitar/pushar (regra do usuário): ao fim de cada etapa, `git add` dos arquivos e sugerir mensagem de commit em inglês.
- Fixtures com sessões reais entram no repo **só depois de redigidas e revisadas pelo usuário**.
