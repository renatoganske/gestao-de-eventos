# Etapa 0: resultados da prova de conceito (Workers + D1)

**Data:** 2026-12-08. Plano em [plano-reescrita-typescript.md](plano-reescrita-typescript.md).

## O que foi montado

- `api/`: Worker com Hono e rotas de medição em `/poc/*`. Não é a API: a etapa 1 recomeça a partir daqui.
- `api/migrations/0001_baseline.sql`: o schema D1 definitivo, convertido das migrations Flyway V1 a V8. Ele segue para a etapa 1.
- Banco D1 `gestao-de-eventos-poc` (localização `enam`) e Worker `gestao-de-eventos-poc`, publicados na conta Cloudflare, em `https://gestao-de-eventos-poc.renatoganske-jr.workers.dev`.
- **Dados sintéticos** no volume da produção: 582 eventos, 432 clientes, 80 locais, 60 profissionais, 6 HDs e nomes com acento. Não foram usados dados reais, porque as rotas de medição são públicas.

Para refazer localmente, sem Docker:

```powershell
cd api; npm install --legacy-peer-deps; npm run db:migrate:local; npm run db:seed:local; npm run dev
```

## Resultados

Medidos na Cloudflare, com chamadas feitas do Brasil. A CPU e o tempo interno vêm dos logs do Worker (`wrangler tail`).

| Operação | Linhas lidas | CPU | Tempo no Worker | Tempo total visto do Brasil |
|---|---|---|---|---|
| Busca, ordem padrão (data) | 2.655 | 1–6 ms | ~270 ms | ~0,35 s |
| Busca ordenada por cliente | 4.978 | 1–2 ms | ~270 ms | ~0,35 s |
| Busca ordenada por local | 7.133 | 1 ms | ~265 ms | ~0,32 s |
| Busca por texto ("joão") | 6.501 | 1 ms | ~280 ms | ~0,36 s |
| Busca por HD (500 por página) | 1.581 | — | — | — |
| Dashboard (3 contagens) | 197 | 0 ms | ~120 ms | ~0,18 s |
| Login (bcrypt custo 10) | 1 | **80–150 ms** | ~200 ms | ~0,3 s |

### 1. Leituras do plano Free: cabe

A busca mais cara leu cerca de 7 mil linhas. O limite grátis é de 5 milhões por dia, o que dá mais de 700 buscas desse tipo por dia antes de chegar a ele. A cópia dos dados gravou 13 mil linhas, contando os índices; o limite é de 100 mil por dia.

### 2. Login: passa do limite de CPU do plano Free

Conferir a senha com bcrypt custo 10, o mesmo dos hashes que existem hoje, gastou de 80 a 150 ms de CPU. O limite do plano Free é de 10 ms por requisição. Mesmo assim, as 8 tentativas terminaram com `ok`.

**Não sei se a conta já está no plano Paid.** Ela tem outros Workers (`studio-hub-*`, `gestao-financeira`). Se estiver no Paid, o problema não existe. Se estiver no Free, a Cloudflare tolera excessos esporádicos, mas um login 10 vezes acima do limite não é algo para contar como garantido. Nesse caso, a saída é o plano Paid (US$ 5/mês). Trocar o bcrypt por outro algoritmo não resolve: todo hash de senha seguro é lento de propósito.

### 3. Latência: boa, mas o banco fica longe

A CPU das buscas é de 1 a 6 ms. Quase todo o tempo é ida e volta ao banco: o D1 fica no leste dos EUA (não há D1 na América do Sul), e cada lote de consultas custa cerca de 120 ms a partir do Brasil.

Também testei rodar o Worker ao lado do banco (`placement`). O tempo interno da busca caiu de 270 para 85 ms, mas o total visto do Brasil quase não mudou (0,28 a 0,31 s), porque a distância passa para o trecho entre você e o Worker. No dashboard, que faz um lote só, ficou pior (de 0,18 para 0,30 s). **Conclusão:** não usar `placement`. Na etapa 1, cada endpoint deve fazer o mínimo de lotes em sequência, de preferência um.

Para comparação, medido em 2026-12-02: a API de hoje no Render, já acordada, respondeu em 0,44 s a uma chamada sem login, que nem chega ao banco. Quando estava dormindo, levou mais de 2 minutos.

### 4. Acentos: a busca funciona, a ordenação muda

- A busca por "JOÃO" encontra "joão", graças à coluna normalizada. ✔
- Na ordenação, nomes com inicial acentuada ("Álvaro", "Ônix", "Ângela") **vão para depois do "z"**, porque o SQLite compara pelos códigos das letras.

No Postgres o resultado depende da colação do banco do Neon, que não consigo ver sem a senha. Se for `C.UTF-8`, a ordem de hoje é igual a esta. Se for `en_US`, "Álvaro" aparece junto dos nomes com "A".

### 5. Chaves estrangeiras e compatibilidade

- O D1 aplica as chaves estrangeiras por padrão, como prevê o plano.
- O schema convertido aplicou sem erro, localmente e na Cloudflare.
- O índice parcial de "um contratante por evento" funciona.
- O `bcryptjs` aceita hashes `$2a$`, o formato que o Spring gera. Isso precisa ser confirmado com o hash real na etapa 7.

## Decisões que dependem de você

1. **Plano da conta:** Free ou Paid? Se for Free, passar para o Paid por causa do login?
2. **Ordenação de nomes acentuados:** proponho ordenar ignorando os acentos ("Álvaro" junto de "Alberto"), com uma segunda coluna normalizada sem acento, só para ordenar. A busca continua igual. Isso pode mudar a ordem de hoje, conforme a colação do Neon.

## Limpeza

O Worker e o banco `gestao-de-eventos-poc` continuam publicados para você conferir. Eles só têm dados sintéticos. Podem ser apagados quando quiser:

```powershell
cd api; npx wrangler delete gestao-de-eventos-poc
```

```powershell
cd api; npx wrangler d1 delete gestao-de-eventos-poc
```
