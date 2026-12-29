# Plano: reescrita em TypeScript na Cloudflare, com banco D1

**Status:** aguardando aprovação. Nenhum código foi escrito.

## Objetivo

Tirar a aplicação do Render e do Neon e levar tudo para a Cloudflare:

- O backend Spring Boot vira um Worker em TypeScript, que também serve o frontend React.
- O banco passa do Postgres (Neon) para o D1, o banco SQLite da Cloudflare.

A virada é única. Até ela, a produção continua no Render com o Neon.

## O que não muda

- Contrato da API: mesmas rotas, JSON e códigos de status (exceção em "Decisões").
- Telas do frontend.
- Os dados: tudo o que está no Neon é copiado para o D1 na virada.

## Custo

US$ 0 no plano Workers Free, se os limites forem respeitados (ver a seção D1). O teto conhecido é o plano Paid, a US$ 5/mês. Ele também resolve o limite de CPU do login, se for preciso.

## Arquitetura

| Parte | Escolha |
|---|---|
| Runtime | Cloudflare Workers; frontend como static assets no mesmo Worker (sem CORS) |
| HTTP | Hono, com zod e `@hono/zod-openapi` |
| Banco | D1 com localização `enam` (leste da América do Norte, a mais próxima do Brasil; o D1 não roda na América do Sul) |
| Acesso ao banco | Kysely com dialeto D1, tipado a partir do schema |
| Migrations | `wrangler d1 migrations`, em `api/migrations/`; substitui o Flyway |
| Autenticação | JWT HS256 e hashes bcrypt copiados de `tb_app_user` |
| Bloqueio de login | Durable Object (o contador em memória de hoje não funciona em Workers) |
| Testes | Vitest no runtime dos Workers, com D1 local; dispensa Postgres e Docker |
| Backup | Time Travel do D1: restauração a qualquer minuto dos últimos 7 dias (Free) ou 30 dias (Paid) |
| Pasta | `api/` na raiz; `gestao-de-eventos/` fica intocada até a limpeza final |

## Conversão do banco para SQLite

Nova migration de base (`0001_baseline.sql`), equivalente ao estado final das V1 a V8 do Flyway:

| Postgres | D1 |
|---|---|
| `uuid` | `TEXT`, gerado pela aplicação com `crypto.randomUUID()` |
| `date` | `TEXT` no formato `AAAA-MM-DD`; a ordem alfabética coincide com a cronológica |
| `boolean` | `INTEGER` 0/1, convertido para `true`/`false` na saída |
| `bigint`, `integer`, `float(53)` | `INTEGER` e `REAL` |
| `varchar(255)` | `TEXT`. O SQLite não limita tamanho; a validação passa a ser da API |

Continuam valendo: chaves estrangeiras (o D1 as aplica por padrão), nomes únicos e o índice parcial de "no máximo um contratante por evento".

**Índices novos**, necessários para o custo: um por `event_id` em cada tabela de vínculo, um por `hd_id` e um por `event_date` em `tb_event`. Sem eles a busca de eventos lê centenas de milhares de linhas e esgota o limite diário do plano grátis.

**Acentos.** No SQLite, `lower()` e `LIKE` só tratam letras sem acento, então "JOÃO" não acharia "joão". Para manter a busca de hoje, cada nome pesquisado ou ordenado ganha uma coluna normalizada, preenchida pela API ao gravar: nome do cliente, código do evento, e nomes de local, tipo e HD. A comparação continua a mesma: maiúsculas e minúsculas são iguais, mas "joao" não acha "joão".

**Ordenação sem acento** (decidido em 2026-12-08, depois da etapa 0). Esses mesmos nomes ganham uma segunda coluna, `*_sort`, em minúsculas e sem acento, usada só no `order by`. Assim, "Álvaro" fica junto de "Alberto", e não depois do "z". A busca continua usando a coluna `*_norm`.

## Transações

O D1 não tem transação aberta durante a requisição, só lotes de comandos que rodam juntos ou falham juntos. Criar, editar e excluir evento ficam assim:

1. Ler e validar: o evento existe? Tipo, HD, clientes, locais e profissionais existem? Se não, responder `404` antes de gravar.
2. Num lote único: gravar o evento, trocar os vínculos e ajustar o espaço usado do HD com a conta feita pelo próprio banco (`used_space_gb = coalesce(used_space_gb, 0) + ?`).

Com um único usuário, o intervalo entre ler e gravar não traz risco real. As chaves estrangeiras continuam como proteção final.

## Comportamentos que o Java faz de forma implícita

Cada um vira teste.

1. Excluir profissional apaga antes as linhas de `tb_professional_specialty` (hoje o JPA faz sozinho).
2. Excluir registro em uso responde `409`.
3. Datas saem como `"AAAA-MM-DD"`; booleanos como `true`/`false`, nunca 0/1.
4. Campos nulos aparecem no JSON como `null`.
5. Em eventos, lista `null` mantém os vínculos e lista vazia remove todos (ADR-0021/0025/0026).
6. Criar, editar e excluir evento ajustam `usedSpaceGb` do HD.
7. Ordenação da busca: vazios sempre por último, desempate por código e id; `%` e `_` digitados são literais.
8. "Hoje" e "este mês" usam `America/Sao_Paulo`.
9. Mensagens de validação no formato `campo: mensagem`, que o frontend mostra ao usuário.

## Etapas (um PR cada, todos para `develop`)

Nenhum destes PRs afeta a produção: o Render só constrói a pasta Java.

| # | Entrega | Pronto quando |
|---|---|---|
| 0 | Prova de conceito: Worker e D1 publicados com dados sintéticos no volume da produção | Medidos: CPU do login bcrypt, linhas lidas pela busca, latência do Brasil; ordenação de nomes com acento conferida; plano Free ou Paid decidido |
| 1 | Base: `api/`, schema D1, erros, JWT, login com bloqueio, `/api/health`, CI, ADR-0034 | Login funciona local e no CI |
| 2 | Tipos de evento, tipos de profissional, especialidades | CRUD e testes |
| 3 | Clientes, locais, HDs (inclui `/options` e `/near-capacity`) | CRUD, contagens e testes |
| 4 | Profissionais e busca por tipo/especialidade | CRUD e testes |
| 5 | Eventos: CRUD, vínculos e espaço do HD | Itens 5 e 6 cobertos |
| 6 | Busca paginada, próximos eventos, dashboard | Filtros e ordenações cobertos |
| 7 | Script de cópia Neon → D1 e comparação de contrato | Cópia de teste com contagens iguais; Java e TypeScript respondem igual |
| 8 | Frontend no Worker e deploy automático por release | App completo em `*.workers.dev`, com dados de teste |
| 9 | Virada: roteiro em `docs/runbooks/` | Critérios abaixo |
| 10 | Limpeza: remover Java, Dockerfiles, `deploy/` e Postgres do compose; release-please para Node; CLAUDE.md e ADRs | Só depois de duas semanas sem problema |

**Script de cópia (etapa 7):** lê o Neon só para leitura, converte os tipos, preenche as colunas normalizadas e gera os `INSERT` para o D1. Ele confere as contagens das 13 tabelas (o histórico do Flyway não vai) e roda quantas vezes for preciso em bancos de teste antes da virada. Comando: `npm run copy:neon` em `api/`, com a URL do Neon só na linha de comando (`$env:NEON_DATABASE_URL`); `--replace` apaga o que houver no D1, `--remote` grava no D1 de produção.

**Comparação de contrato (etapa 7):** é a principal proteção de uma virada única. Os mesmos endpoints são chamados no Java, sobre o Neon, e no Worker, sobre a cópia em D1, e o script aponta as diferenças. Comando: `npm run compare:contract` em `api/`, com o Worker local rodando (`npm run dev`) e `JAVA_API_URL`, `COMPARE_USERNAME` e `COMPARE_PASSWORD` só na linha de comando. Só faz GETs; o console mostra contagens e rotas, e o relatório com os detalhes (dados reais) fica em `api/.copy/`, fora do git.

## Virada e volta

1. Não usar o app nem os scripts de importação durante a virada.
2. Copiar o Neon para o D1 de produção e conferir as contagens.
3. Conferir: login, contagens do dashboard iguais às do Render, busca, criar e excluir um evento de teste.
4. Passar a usar o endereço novo.

**Volta:** o Render e o Neon ficam como estavam. Voltar é usar o endereço antigo, mas **o que for gravado no D1 depois da virada não existe no Neon** e teria de ser refeito à mão. Por isso, nos primeiros dias, anote o que for cadastrado. O Render e o Neon só são desligados na etapa 10.

## O que só você pode fazer

- Criar ou confirmar a conta na Cloudflare.
- Criar o token de deploy e salvá-lo nos secrets do GitHub.
- Na virada, rodar o script de cópia com a senha do Neon digitada na hora (ela não vai para arquivo nem para a conversa).
- Informar se há domínio próprio.

## Decisões embutidas neste plano

Aprovar o plano aprova estas escolhas. Mude o que quiser.

1. **Cliente inexistente passa a responder `404`** (hoje `500`, débito registrado no CLAUDE.md). Única mudança de contrato.
2. **Endereço inicial `*.workers.dev`**, domínio depois.
3. **Documentação OpenAPI só no ambiente local**, como hoje.
4. **Trabalho da VPS:** fechar o PR #120 e as issues #115 a #117; os arquivos saem na etapa 10.
5. **ADRs:** a [ADR-0034](adr/0034-backend-typescript-em-workers-com-d1.md) registra a reescrita e o D1 e substitui as ADRs de Flyway (0006), Dockerfile (0015), Spring Security (0017), imagem única (0031), VPS e backup (0032 e 0033), além da 0030 (Neon). O número 0034 era o previsto para o deploy da VPS (PR #120), que foi fechado sem merge.

## Riscos

| Risco | Tratamento |
|---|---|
| bcrypt passar do limite de CPU do plano Free (10 ms) | Medido na etapa 0; saída: plano Paid |
| Busca de eventos estourar as leituras do plano Free | Índices; medido na etapa 0 e com os dados reais na etapa 7 |
| Ordem de nomes com acento diferente da atual | Conferido na etapa 0; decidido ordenar ignorando acentos (colunas `*_sort`) |
| Regressão na busca de eventos | Portar os testes atuais e comparar contratos |
| Erro na cópia dos dados | Script testado várias vezes; contagens conferidas; Neon intacto |
| Volta depois da virada perder o que foi gravado no D1 | Anotar os cadastros dos primeiros dias; Render e Neon ficam no ar |
| Mudança no Java durante a reescrita | Evitar features novas até a virada, ou fazê-las nos dois |

## Fora do escopo

- Features novas ou mudança de modelo de dados (a conversão para SQLite mantém as mesmas tabelas e campos).
- Backup de longo prazo, além dos 7 ou 30 dias do Time Travel: decisão separada.
- Scripts de importação de HDs: só mudam o endereço. Parte deles já está desatualizada desde a ADR-0029; em especial, **não rode `limpa_orfaos.py`**, que lê um campo `events` que não existe mais e tentaria excluir todos os clientes.

## Como você vai testar

Sem Docker:

```powershell
cd api; npm run dev
```

```powershell
cd frontend; npm run dev
```
