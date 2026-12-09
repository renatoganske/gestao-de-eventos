/**
 * Colunas derivadas dos nomes pesquisáveis (ADR-0034). O SQLite só trata letras sem
 * acento em `lower()` e `LIKE`, então a API grava as versões já normalizadas.
 */

/** Valor de `*_norm`, usado na busca: só minúsculas, mantendo os acentos ("joao" não acha "joão"). */
export const toSearchKey = (value: string) => value.toLowerCase()

/** Valor de `*_sort`, usado no `order by`: minúsculas e sem acento ("Álvaro" fica junto de "Alberto"). */
export const toSortKey = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
