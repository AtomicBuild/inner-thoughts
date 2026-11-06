# Etapa 0 — Avaliação do Code Insights

**Data:** 2026-11-04
**Repo avaliado:** https://github.com/melagiri/code-insights (MIT, v4.11.0, último commit 2026-06-01)
**Pergunta:** partir de um fork, importar só o formato/ideias, ou começar do zero?

## O que o Code Insights é

Monorepo pnpm em TypeScript com ~42k linhas: `cli/` (sync, hooks, análise), `server/` (Hono, API local, LLM) e `dashboard/` (React + shadcn). SQLite em `~/.code-insights/data.db`. Instalação via `npx @code-insights/cli`.

Cobre bem a parte de **captura e retrospectiva**:

| Capacidade | Estado |
|---|---|
| Providers | Claude Code, Cursor (SQLite do workspace), Codex CLI, Copilot CLI, VS Code Copilot Chat |
| Hook `SessionEnd` | Sim (`install-hook`), com worker destacado para analisar em background |
| Análise | Facets (outcome, workflow, friction points com categoria/atribuição/severidade, effective patterns), summary, decisions, learnings, prompt quality (5 dimensões) |
| Padrões entre sessões | `reflect` semanal: friction, effective patterns, tendência de prompt quality |
| Export | Regras para CLAUDE.md / .cursorrules (`server/src/export/agent-rules.ts`) |
| LLM | Anthropic, OpenAI, Gemini, Ollama, llama.cpp e **`claude -p` nativo** (zero custo para quem tem assinatura do Claude Code) |
| Cache | Bloco de conversa com `cache_control: ephemeral`, instruções fora do bloco |
| Testes | vitest com fixtures JSONL, cobertura medida em CI |

## O que falta em relação ao PRD

| Requisito do PRD | No Code Insights |
|---|---|
| **Recommendation com ciclo de vida** (proposed → approval → adoption → subsequent_result) | Não existe. Export de regras é um texto gerado sob demanda, sem estado |
| **Developer feedback** (useful / incorrect / completed) | Não existe |
| **Editar entradas do journal** | `JournalPage` só lista insights |
| **Evidência ligada a eventos** | `evidence` são strings citadas ("User#4: ...") e não IDs de evento; não dá para clicar e abrir a troca |
| **Journal no formato do PRD** (went well / friction / improve / lesson / action) | Modelo diferente: facets + decisions + learnings. Parecido, mas não o mesmo |
| **Redação de secrets** antes de persistir | Não existe. Conteúdo bruto vai para o SQLite e para o LLM |
| **Consentimento explícito** para análise externa | Não é pedido; `init` configura provider e segue |
| **Privacidade por padrão** | Telemetria PostHog **ligada por padrão** (opt-out via env/config) |
| **Repos excluídos / retenção** | Não existe |
| GitHub outcome (P1) | Não existe |
| Learning experiments (P1) | Não existe |

E tem bastante escopo que o PRD **não quer**: Dispatch (gera posts de blog/LinkedIn), AI Fluency Score compartilhável, gamificação, analytics de custo.

## Decisão: começar do zero, importando ideias

Motivos:

1. **O diferencial do PRD não está lá.** Recommendation lifecycle, feedback, evidência por evento e edição seriam novos de qualquer forma. Num fork, viriam em cima de um modelo de dados diferente (`insights` genérico com `type`) que teríamos de migrar.
2. **Privacidade é oposta.** Telemetria opt-out, sem redação e sem consentimento. Tirar isso de um fork é mais trabalho que não colocar.
3. **Tamanho.** 42k linhas com Dispatch, fluency score e 5 providers. Manter um fork sincronizado com upstream enquanto removemos metade dele não compensa para um MVP de 15 dias.
4. **Manutenção.** Último commit em junho de 2026. Não dá para contar com o upstream para acompanhar mudanças de formato do Claude Code.

## O que importar (sem copiar código)

- **Formato dos providers.** `docs/source-tool-format-analysis.md` e `cli/src/providers/*.ts` documentam os formatos de Claude Code, Cursor, Codex e Copilot. Usar como referência quando os adapters chegarem.
- **Hook `SessionEnd`.** Padrão de ler `session_id`, `transcript_path`, `cwd` do stdin, guard contra recursão (`HOOK_ACTIVE`) e worker destacado com log em arquivo.
- **Ignorar pastas de `claude -p`.** Sessões de análise criadas em tmpdir aparecem como projetos (`var-folders`, `-tmp`) e precisam ser puladas.
- **`claude -p --json-schema` como runner.** Análise sem chave de API para quem tem Claude Code. Vale como opção de provider na Etapa 2.
- **Bloco de conversa cacheável** separado das instruções por sessão.
- **Taxonomia de fricção** como semente da nossa: wrong-approach, knowledge-gap, stale-assumptions, incomplete-requirements, context-loss, scope-creep, repeated-mistakes, documentation-gap, tooling-limitation; atribuição user-actionable / ai-capability / environmental (bate com developer / agent / environment do PRD).
- **Campo `_reasoning`** no JSON do LLM, guardado para ajustar prompts e não mostrado ao usuário.
- **Exemplo de insight "excelente"** no prompt como régua de qualidade.

## Impacto no plano

Nenhuma mudança nas etapas 1–6. A Etapa 2 ganha a opção de runner `claude -p` ao lado da API Anthropic.
