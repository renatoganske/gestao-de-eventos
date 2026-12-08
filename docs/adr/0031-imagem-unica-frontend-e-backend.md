# ADR-0031: Imagem única com frontend e backend, e rotas públicas da SPA em lista explícita

**Data:** 2026-12-01
**Status:** Aceito (executa a [ADR-0012](0012-stack-frontend-react-ts-vite.md) no deploy; complementa a [ADR-0015](0015-dockerfile-backend.md) e a [ADR-0017](0017-autenticacao-spring-security-jwt.md)); será substituída pela [ADR-0034](0034-backend-typescript-em-workers-com-d1.md) na virada

## Contexto

A aplicação vai para uma VPS da Hostinger. A ADR-0012 previa um artefato único (a SPA servida pelo Spring Boot, sem CORS), mas isso nunca chegou ao deploy: o `Dockerfile` empacota só o backend, e o `SecurityConfig` exigia autenticação também para os arquivos estáticos e para as rotas do React.

## Decisão

1. **`Dockerfile` na raiz do repositório**, com três estágios: build da SPA (Node 24), build do jar (JDK 21), que recebe o `dist/` em `static/`, e runtime (JRE 21). O `.dockerignore` da raiz ignora tudo e libera só o que o build copia.
2. **`gestao-de-eventos/Dockerfile` fica como está até a virada**, porque o Render continua sendo a produção e constrói a partir dele. É removido quando o Render for desligado.
3. **Rotas públicas em lista explícita** (`SpaRoutes`): os arquivos do build e as rotas do React, apenas para `GET` e `HEAD`. O resto continua exigindo autenticação, inclusive Swagger e `api-docs` em produção.
4. **Rotas do React redirecionadas para o `index.html`** por view controllers que usam a mesma lista. Um teste compara a lista com o `frontend/src/App.tsx`.

## Racional

- A lista explícita nega por padrão: um endpoint novo fora de `/api` (Actuator, por exemplo) não fica público por esquecimento. O custo é registrar cada rota nova do React em `SpaRoutes`, e o teste falha se isso for esquecido.
- Mesma origem: sem CORS e sem URL de API configurável no frontend.
- Dois Dockerfiles são uma duplicação temporária, em troca de não mexer no deploy em produção.

## Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| Liberar todo `GET` fora de `/api/**` | Libera por padrão o que surgir depois |
| Servir a SPA pelo proxy reverso, em outro container | Revisa a ADR-0012 e cria dois artefatos para versionar juntos |
| Mudar o contexto do `Dockerfile` atual | Quebraria o deploy do Render até a configuração do painel ser ajustada |
| `HashRouter` no frontend | Muda as URLs só para evitar uma configuração pequena no backend |
