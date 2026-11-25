# ADR 0001 — Começar do zero em vez de fazer fork do Code Insights

**Status:** aceita · **Data:** 2026-11-04

## Contexto

O PRD pede avaliar o Code Insights (melagiri/code-insights, MIT) como ponto de partida. A avaliação está em [`docs/code-insights-eval.md`](../code-insights-eval.md).

## Decisão

Construir o Inner Thoughts do zero, usando o Code Insights só como referência de formatos de sessão, hook e prompts.

## Motivos

- O núcleo do PRD (ciclo de vida de recomendação, feedback do dev, evidência por evento, edição) não existe lá e exigiria migrar o modelo de dados.
- Privacidade oposta ao PRD: telemetria opt-out, sem redação, sem consentimento.
- 42k linhas com escopo que não queremos (Dispatch, fluency score); manter fork custa mais que não ter.

## Consequências

- Adapters e hook são escritos por nós, com fixtures reais do Claude Code.
- `claude -p --json-schema` entra como opção de runner na análise.
- Taxonomia de fricção do Code Insights serve de semente para a nossa.
