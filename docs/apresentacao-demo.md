# Lightning talk — Inner Thoughts (5 min)

## Antes de começar (2 min de preparo)

```bash
pnpm cli open
```

Deixe abertas, em abas:
1. http://127.0.0.1:4747/#/sessions/1b4ebdf5-… (SQLAlchemy session parameter convention)
2. http://127.0.0.1:4747/#/ (Review: dashboard com tendências e triagem)

Zoom do navegador em 125%. Feche o terminal com logs.

## Roteiro (tempo acumulado)

**0:00 — O gancho (slide 1, 30 s)**
"Todo mundo aqui passa horas por dia com Claude Code / Cursor. O que a gente
aprende nessas horas fica perdido no histórico. Inner Thoughts lê esse
histórico e escreve o retrô que ninguém escreve."

**0:30 — Como funciona (slide 2, 45 s)**
Transcripts locais → redação de segredos → sinais em código (erros, correções,
testes) → modelo pequeno extrai observações com evidência → modelo forte
escreve o journal só se a sessão foi complicada. Tudo local, SQLite,
consentimento explícito, log do que sai.

**1:15 — Demo (2 min 30)**
- Abrir a sessão `1b4ebdf5`. Ler a task em voz alta.
- "What caused friction": o ponto dos 579 failed + 1377 errors. Clicar na
  evidência → mostrar a troca real onde o arquivo untracked inflou a suíte.
  "Não é opinião do modelo, é link para a conversa."
- "Lesson worth keeping" + recomendação `checklist`. Clicar **Approve** →
  aparece o texto pronto para colar num CLAUDE.md / checklist. "Ele nunca
  escreve no repo; você decide."
- Dar `useful` numa rec. "Esse feedback é o que vai calibrar os prompts."
- Voltar para Review: fricção por semana por causa raiz, correções por sessão, fricções mais frequentes.
  "Em 13 sessões do broker: 72 observações, as campeãs foram
  incomplete-requirements e tooling-limitation."

**3:45 — O que o piloto mostrou (slide 3, 45 s)**
13 sessões reais, US$3,46 no total, ≈US$0,27 por sessão. 4 journals eu usaria
sem editar, 6 parciais, 3 lixo (sessões triviais — já corrigido com um gate).
Recomendações concretas que saíram: `--disable-row-security` no pg_dump,
`docker rm -f -v`, `docs/secrets-sync.md`.

**4:30 — Pedido (slide 4, 30 s)**
"Quero 2–3 voluntários para rodar `npx inner-thoughts init` nas próprias
sessões por uma semana e me dizer se o journal é útil ou incorreto. Hoje só
Claude Code; Codex e Cursor vêm depois — o modelo de dados já é independente
do agente."

## Perguntas prováveis

- **Privacidade?** Local, SQLite em `~/.inner-thoughts`. Só sai o digest
  redigido, e só com consentimento. Tudo que sai fica em `outbound/`.
- **Custo?** ≈US$0,05 sessão simples, ≈US$0,5 complicada (sonnet). Usa o login
  do Claude Code, sem chave extra.
- **E o Cursor?** Adapter planejado; o core não sabe nada de Claude Code.
- **Ele pode estar inventando?** Toda afirmação precisa citar eventos reais;
  referências inválidas são descartadas. No piloto: 321 referências, 0 inválidas.
- **Vai virar métrica de RH?** Não. É journal pessoal; o único compartilhamento
  previsto é team_learning opt-in.

## Se a demo quebrar

`pnpm cli analyze 1b4ebdf5 --signals-only` imprime o journal já salvo no
terminal. Slides têm o conteúdo do journal como fallback.
