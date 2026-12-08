# ADR-0034: Backend reescrito em TypeScript nos Cloudflare Workers, com banco D1

**Data:** 2026-12-08
**Status:** Aceito (passa a valer na virada, etapa 9 do [plano](../plano-reescrita-typescript.md); até lá a produção continua no Render com o banco no Neon)

## Contexto

Não há VPS: a hospedagem passa a ser só a Cloudflare (2026-12-02). Isso tira de cena as ADRs [0032](0032-hospedagem-em-vps-com-docker-compose.md) e [0033](0033-backup-com-pg-dump-e-rclone.md). Hoje a produção roda no Render, que dorme sem uso e leva mais de 2 minutos para acordar, e no Neon. O keep-alive da [ADR-0030](0030-neon-na-mesma-regiao-do-render-e-keep-alive.md) não estava ativo quando medido.

A Cloudflare tem duas formas de rodar o backend:

- O Java como está, em Cloudflare Containers. Custa cerca de US$ 12 por mês e mantém a partida lenta da JVM.
- Uma reescrita para o runtime dos Workers. Ela custa entre 8 e 12 PRs e fica dentro do plano Workers Paid (US$ 5 por mês), que a conta já tem.

A prova de conceito ([etapa 0](../poc-cloudflare-d1.md)) mediu os pontos de risco no volume real: linhas lidas, CPU do bcrypt, latência a partir do Brasil e ordenação com acentos.

## Decisão

1. **O backend é reescrito em TypeScript, com Hono, em Cloudflare Workers**, na pasta `api/`. O contrato da API (rotas, JSON, códigos e mensagens de erro) é mantido, porque o frontend e os scripts de importação de HDs dependem dele. A única mudança é o cliente inexistente, que passa a responder `404` (hoje `500`).
2. **O banco passa do Postgres (Neon) para o D1** (SQLite), criado na localização `enam`, porque o D1 não roda na América do Sul. O schema fica em `api/migrations/` e é aplicado com `wrangler d1 migrations apply`.
   - Busca sem diferenciar maiúsculas: colunas `*_norm`, preenchidas pela API, porque o `lower()` do SQLite não trata acento.
   - Ordenação ignorando acentos: colunas `*_sort`.
   - Escritas que mexem em várias tabelas: num único `batch()`, porque o D1 não tem transação interativa.
3. **A virada é única** ("tudo de uma vez"). O Render e o Neon ficam no ar como caminho de volta até a etapa 10.
4. **Autenticação equivalente à da [ADR-0017](0017-autenticacao-spring-security-jwt.md):**
   - Usuário único com senha em bcrypt. Os hashes atuais do Spring continuam valendo.
   - JWT HS256 de 24 h, com `JWT_SECRET` guardado como segredo do Worker.
   - Bloqueio de 15 minutos depois de 5 falhas por usuário. O contador fica num Durable Object, então, ao contrário do mapa em memória do Java, sobrevive a reinícios.
   - O usuário é criado por `npm run user:create`, no lugar do `AdminUserSeeder`.
5. **Testes com Vitest no runtime dos Workers** (`@cloudflare/vitest-plugin`), com D1 e Durable Objects locais, e um job `api-test` na CI.
6. **Sem `placement`**: na etapa 0, ele não melhorou o tempo visto do Brasil. Cada endpoint deve fazer o mínimo de lotes de consultas em sequência.

Esta ADR substitui, a partir da virada:

| ADR | Assunto | Por quê |
|---|---|---|
| [0006](0006-adotar-flyway.md) | Flyway | O schema passa às migrations do D1 |
| [0015](0015-dockerfile-backend.md) | Dockerfile do backend | Workers não usam imagem |
| [0017](0017-autenticacao-spring-security-jwt.md) | Spring Security + JWT | Reimplementada no Worker (item 4) |
| [0030](0030-neon-na-mesma-regiao-do-render-e-keep-alive.md) | Neon e keep-alive | Sem Neon e sem Render |
| [0031](0031-imagem-unica-frontend-e-backend.md) | Imagem única | O frontend passa a ser servido pelo Worker (etapa 8) |
| [0032](0032-hospedagem-em-vps-com-docker-compose.md) | VPS | Nunca adotada |
| [0033](0033-backup-com-pg-dump-e-rclone.md) | Backup com `pg_dump` | Nunca adotado; o D1 tem recuperação por Time Travel (30 dias no plano Paid) |

## Racional

- **Custo e operação:** fica tudo numa conta só, dentro dos US$ 5 por mês que a conta já paga, sem servidor dormindo nem JVM para acordar.
- **Folga medida:** a busca mais cara leu cerca de 7 mil linhas. O login gasta de 80 a 150 ms de CPU, aceito no plano Paid. As buscas responderam em cerca de 0,35 s vistas do Brasil.
- **Contrato mantido:** o frontend e os scripts de importação não precisam mudar. Uma comparação de respostas Java × TypeScript (etapa 7) confere isso antes da virada.

## Consequências

- Durante a reescrita há dois backends. Correções no Java até a virada precisam ser repetidas no TypeScript.
- Comportamentos que o JPA fazia sozinho viram código e teste explícitos: apagar vínculos, ajustar o espaço do HD, formato de datas e booleanos.
- O que for gravado no D1 depois da virada não existe no Neon. Voltar ao Render exige refazer esses cadastros à mão.
- O banco fica no leste dos EUA. Cada lote de consultas custa cerca de 120 ms a partir do Brasil.
- Um token emitido para um usuário que depois foi apagado continua aceito até vencer, porque o Worker não consulta o banco a cada requisição, ao contrário do Spring. Com um único usuário, isso foi aceito.
- O Java, os Dockerfiles, `deploy/` e o Postgres do compose saem na etapa 10, duas semanas depois da virada.

## Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| Java em Cloudflare Containers | Cerca de US$ 12 por mês e partida lenta da JVM |
| Migração gradual, com o Worker repassando ao Render | Dois sistemas em produção por semanas; o Renato preferiu a virada única |
| Manter o Neon, com Hyperdrive | Mais um fornecedor e mais um ponto de latência; o volume cabe com folga no D1 |
| Trocar o bcrypt por um hash mais leve | Todo hash de senha seguro é lento de propósito, e os hashes atuais deixariam de valer |
