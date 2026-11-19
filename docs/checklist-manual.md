# Checklist de teste manual — Etapas 1 a 6

Tudo abaixo foi feito sem commit. Antes de começar: `pnpm install` na raiz.
O Node precisa ser 24 (`volta` já pina 24.19.0 no `package.json`; o 22.7 padrão
da máquina dá segfault com o `better-sqlite3`).

## Estado atual da máquina

- `~/.inner-thoughts/` existe, com as 225 sessões importadas e **consentimento
  ligado** (`claude-cli`, haiku/sonnet). As 13 sessões do broker foram analisadas
  (ver `docs/pilot-baseline.md`). Os 101 jobs de auto-análise das sessões dos
  últimos 7 dias foram marcados como `done` para não gastar ~US$50 sem você ver.
- O hook **não** foi instalado em `~/.claude/settings.json` (deixei para você
  confirmar).
- Ficaram dois servidores de teste rodando nas portas 4747 e 4749 (store em
  `/tmp/it-test`). Mate com `lsof -ti:4747,4749 | xargs kill`.
- Pacote `npm pack` testado numa pasta limpa com Node 24: `init --yes` instala o
  hook, `hook uninstall` remove; o `settings.json` só muda pelo hook.

## 1. Base

- [ ] `pnpm test` → 15 testes passam; `pnpm typecheck` limpo.
- [ ] `pnpm cli status` lista as sessões (coluna repo, eventos, tokens).
- [ ] `pnpm cli reflect` imprime a reflexão da semana.

## 2. UI (`pnpm cli open`)

- [ ] Abre o navegador em http://127.0.0.1:4747. Lista de sessões com filtro.
- [ ] Sessão do broker `1b4ebdf5` (SQLAlchemy session parameter convention):
      journal com task / successes / friction / improvements / learning /
      suggested action. Clicar numa evidência abre os eventos citados — eles
      batem com o texto?
- [ ] Editar um campo do journal e salvar (fica marcado `edited by user`).
- [ ] Feedback useful / incorrect / completed numa recomendação.
- [ ] Aprovar uma recomendação → aparece o asset (guideline / rule / skill /
      checklist) para copiar. Confira que nada foi escrito no repo broker.
- [ ] Busca (`/search`) por "migration" ou "PII" encontra eventos.
- [ ] Review: KPIs com tendência, fricção por semana por causa raiz, correções por sessão, votos do compare; triagem no topo quando houver pendentes.
- [ ] Settings: lista de sessões capturadas, por mês, com filtro de repositório.
- [ ] Settings: desligar/ligar consentimento; excluir um repositório.
- [ ] Apagar uma sessão pequena (ex. `0b4408a3`) e ver que some da lista.

## 3. Revisão dos journals do piloto (o que mais importa)

Para cada uma das 13 sessões do broker, marque no `docs/pilot-baseline.md`:
útil / parcialmente / incorreto, e o que faltou. Pontos para olhar:

- [ ] O "task" descreve o que você realmente estava fazendo?
- [ ] As frictions apontam culpa certa (você / agente / ambiente)?
- [ ] Alguma recomendação você aplicaria de verdade? Qual?
- [ ] Vazou algum segredo? (`sqlite3 ~/.inner-thoughts/data.db "select content
      from events where content like '%sk-%' limit 5"`; os envios estão em
      `~/.inner-thoughts/outbound/`).

## 4. Hook do Claude Code

- [ ] `pnpm cli hook` → "not installed".
- [ ] `pnpm cli init` (sem `--yes`): mostra o JSON do hook, pede confirmação,
      pede consentimento, importa. Confira `~/.claude/settings.json` (backup em
      `settings.json.bak-inner-thoughts`).
- [ ] Abra uma sessão curta no Claude Code, encerre (`/exit`). Em
      `~/.inner-thoughts/hook.log` deve aparecer `session-end <id>: ingested 1,
      queued 1` e, com consentimento ligado, a análise roda em background
      (`inner-thoughts work`). Depois `pnpm cli status` mostra a sessão.
- [ ] `pnpm cli hook uninstall` limpa o settings.json.

Observação: o comando gravado no hook aponta para o `tsx` deste repositório
(`npx tsx .../packages/cli/src/index.ts session-end`). Quando publicar o pacote,
rode `init` de novo a partir do pacote instalado para trocar o caminho.

## 5. Pacote npm

- [ ] `pnpm --filter @inner-thoughts/web build && pnpm --filter inner-thoughts bundle && (cd packages/cli && npm pack)`
- [ ] Numa pasta vazia: `npm i ./inner-thoughts-0.0.1.tgz && npx inner-thoughts --help`.

## 5b. Mudanças feitas depois da revisão dos journals

- [ ] `pnpm cli analyze 0b4408a3 --force` → "No journal: trivial session ...", sem custo.
- [ ] Na UI, a sessão `0b4408a3` mostra "analyzed and judged trivial".
- [ ] `pnpm cli analyze 572b4d72 --force` (≈US$0,7) → o journal não repete RLS / `docker rm -v`;
      o log mostra `continues ab7a6ae5, d8613868, 435a9796`.
- [ ] Tabela de qualidade e minhas notas em `docs/pilot-baseline.md` — concorda com os vereditos?

## 5c. Inglês

- Prompts v2 sempre escrevem journal/observações em inglês.
- `pnpm cli translate-titles [--dry-run]` traduz títulos de sessão (vêm do Claude
  Code na língua da conversa). Rodado uma vez (216 títulos, US$0,10); sessões
  novas chegam em português até rodar de novo — candidato a entrar no `open`.

## 6. Decisões para amanhã

- Modelo forte: sonnet custa ~US$0.5/sessão complicada. Vale manter ou cair para
  haiku em tudo?
- Auto-análise: `autoAnalyzeDays: 7` enfileirou 101 sessões. Reduzir para 1–2
  dias, ou só analisar sob demanda na UI?
- Fixtures: `packages/adapter-claude-code/src/__fixtures__` são sintéticas; se
  quiser golden files reais do broker, precisa revisar a redação antes de
  entrar no repo.
