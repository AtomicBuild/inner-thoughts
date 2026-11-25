# Roteiro de demo — Inner Thoughts dentro do Claude Code (≈8 min)

Demo dos comandos novos do mod (`packages/claude-mod`): a faixa de lições,
`/inner-lessons` e `/inner-compare`. O journal na UI entra só como apoio.

## Preparo (15 min, de preferência um dia antes)

1. **UI no ar**: `pnpm cli open --port 56558` (ou confirmar que `http://127.0.0.1:56558`
   responde). Deixar aberta a aba
   `http://127.0.0.1:56558/#/sessions/22a99241…` (Inner Thoughts developer
   journal PRD, sessão deste repositório).
2. **Aprovar 2 recomendações** nessa sessão, pela UI (botão Approve):
   - `project_rule`: "In pnpm monorepos with native dependencies
     (better-sqlite3, esbuild), add allowBuilds/onlyBuiltDependencies…"
   - `personal_guideline`: "Before a planned batch of multiple Write calls,
     proactively switch the session to acceptEdits mode…"
   Hoje todas as 22 recomendações estão `pending`. Com as duas aprovadas, a
   faixa mostra lições aprovadas de verdade e não só "(N pending approval)".
3. **Mod carregado**: `~/.claude/settings.json` já tem
   `CLAUDE_CODE_PLUGIN_DIRS` apontando para
   `.../inner-thoughts/packages/claude-mod` e `pluginConfigs["inner-thoughts"]`
   com `includePending: true`. Conferir com:
   ```bash
   pnpm cli lessons --repo "$PWD" --include-pending
   ```
   Tem que listar as lições. Se vier vazio, a faixa também vem vazia.
4. **Sessão nova do Claude Code neste repositório** (app desktop). O plugin
   carrega no `session.start`, então sessão aberta antes do preparo não serve.
5. **Ensaiar `/inner-compare`** uma vez com o prompt da seção 3 para aquecer e
   ver o pane abrir. Custa centavos (duas completions sem tools).
6. Fechar terminais com log. Zoom do app em 125%.

## Roteiro (tempo acumulado)

### 0:00 — Gancho (45 s)

"O Inner Thoughts lê as sessões do Claude Code, escreve um journal com o que
deu certo e o que travou, e gera recomendações. Até aqui era uma UI que você
precisava abrir. Agora as lições voltam para dentro do chat, sem o dev fazer
nada. É isso que vou mostrar: três coisas, uma faixa e dois comandos."

### 0:45 — A faixa acima do prompt (1 min)

Abrir a sessão nova do Claude Code neste repositório. Apontar a faixa:

> **Inner Thoughts** · N lessons from M past sessions applied to this conversation

- Clicar **Show list**: abre o pane **Inner Thoughts · lessons**, com as
  lições agrupadas por tipo, uma por cartão (ação, o porquê, sessão de origem,
  `pending` em destaque). Rola, então 600 lições cabem sem poluir o chat.
- Dizer: "Isso custa zero tokens. É só UI. O dev vê que o Inner Thoughts está
  trabalhando sem abrir nada."
- Clicar **Hide** e mostrar que some. "Quem não quer ver, esconde."

### 1:45 — `/inner-lessons` (1 min 30)

Digitar:

```
/inner-lessons
```

- Responde no chat com um resumo de três linhas (quantas lições, de quantas
  sessões, quantas por tipo) e abre o pane com a lista completa. Explicar de
  onde vem: o mod roda
  `inner-thoughts lessons --repo <cwd> --json` no início da sessão e anexa o
  resultado como **última seção do system prompt de todo turno**. Lições
  aprovadas do repositório atual mais as `personal_guideline`, que valem em
  qualquer repositório.
- "Recarregar serve para quando você acabou de aprovar algo na UI e não quer
  abrir sessão nova." Se der tempo: aprovar uma terceira recomendação na aba
  da UI, voltar e rodar `/inner-lessons` de novo. A contagem na faixa sobe.
- Frisar: nada é escrito no repositório. A injeção é em memória, por sessão.

### 3:15 — A lição em ação (1 min 30)

Pedir algo que esbarre numa lição aprovada:

> Crie três arquivos de exemplo em packages/core/examples com casos de uso do store

Esperado: o Claude abre com uma linha do tipo
"Applying an Inner Thoughts lesson from session 22a99241: switching to
acceptEdits before a batch of writes" e só depois age.

- "Ele é instruído a dizer, em uma linha, quando uma lição mudou o que fez.
  Dá para auditar qual sessão antiga está influenciando a atual."
- Se ele não citar: não forçar; seguir para o compare, que mostra a diferença
  de forma controlada.

### 4:45 — `/inner-compare` (2 min 30) — o ponto alto

Digitar:

```
/inner-compare Vou adicionar better-sqlite3 como dependência nova em um pacote deste monorepo. O que preciso fazer?
```

- Abre o pane **inner-compare** com duas colunas: **A** sem as lições, **B**
  com as lições. Mesmo modelo (sonnet por padrão), mesmo system prompt base;
  a única diferença é a seção de lições.
- Apontar a diferença concreta: B cita `allowBuilds` /
  `onlyBuiltDependencies` do pnpm; A em geral manda só instalar.
- Mostrar o uso de tokens de cada lado no pane. "Duas completions sem tools,
  centavos."
- **Votar em B.** Explicar o que acontece:
  - as recomendações usadas recebem feedback `useful` no journal (abrir a aba
    da UI e mostrar o chip marcado);
  - o voto vai para `~/.inner-thoughts/compare-votes.jsonl`.
  "Esse é o loop fechado: sessão → journal → lição → chat → voto → journal."
- Se der tempo, um segundo compare com prompt neutro ("Explique o que faz o
  pacote redaction") para mostrar que, quando a lição não se aplica, A e B
  saem parecidos. "Não é mágica, é contexto."

### 7:15 — Limites e pedido (45 s)

- Só Claude Code hoje; o mod depende do sistema de hooks do app desktop.
- Lições pendentes entram só com `includePending: true`; o padrão é só
  aprovadas.
- Custo extra do mod é só o `/inner-compare` explícito.
- Pedido: rodar `npx inner-thoughts init` mais o plugin por uma semana e
  votar nos compares. Os votos são o que calibra os prompts.

## Perguntas prováveis

- **Isso polui o contexto?** Uma seção no fim do system prompt, no máximo 20
  lições, texto curto. A faixa e a lista não gastam token.
- **Por que não escrever no CLAUDE.md?** O app nunca escreve no repositório.
  O asset aprovado na UI é texto para colar onde o dev quiser; o mod injeta
  por sessão, em memória.
- **E se a lição estiver errada?** `incorrect` na UI tira ela da injeção.
  Pendente só entra com `includePending`.
- **Dá para trocar o modelo do compare?** `pluginConfigs["inner-thoughts"].options.model`
  (alias como `sonnet`, `opus`).
- **Funciona no terminal?** `claude --plugin-dir .../packages/claude-mod`.
  A CLI `inner-thoughts` precisa estar no PATH; neste repo o mod roda com `tsx`.

## Se a demo quebrar

- **Faixa não aparece**: sessão nova (o plugin carrega no início). Conferir
  `CLAUDE_CODE_PLUGIN_DIRS` no `settings.json`. Fallback no terminal:
  `pnpm cli lessons --repo "$PWD" --include-pending` mostra o que seria injetado.
- **Faixa diz "no approved lessons"**: aprovar na UI e rodar `/inner-lessons`.
- **Faixa diz "could not read lessons"**: a CLI não rodou. Rodar
  `pnpm cli lessons --repo "$PWD"` no terminal e ler o erro.
- **`/inner-compare` falha ou demora**: mostrar o `compare-votes.jsonl` do
  ensaio e narrar o pane. O comando responde no chat com a linha
  "answered ... with and without N lesson(s)" mesmo se um lado falhar.
- **UI fora do ar**: `pnpm cli open --port 56558` (a 4747 está presa por um servidor de teste antigo com outro store).
