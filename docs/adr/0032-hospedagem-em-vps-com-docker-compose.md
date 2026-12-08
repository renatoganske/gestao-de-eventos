# ADR-0032: Hospedagem em VPS com Docker Compose, Caddy e PostgreSQL 18

**Data:** 2026-12-01
**Status:** Substituída pela [ADR-0034](0034-backend-typescript-em-workers-com-d1.md): sem VPS, a hospedagem é só a Cloudflare (nunca entrou em produção)

## Contexto

A produção roda no Render com o banco no Neon, ambos em planos gratuitos. O serviço dorme sem tráfego, e a lentidão já medida vinha da distância entre aplicação e banco. A aplicação vai para uma VPS da Hostinger, com a imagem única da [ADR-0031](0031-imagem-unica-frontend-e-backend.md).

## Decisão

1. **Docker Compose em `deploy/compose.yml`**, separado do `docker-compose.yml` de desenvolvimento, com três serviços: `db`, `app` e `caddy`.
2. **PostgreSQL 18 na própria VPS**, a mesma versão principal do banco atual. A porta não é publicada, e só o `app` compartilha rede com o banco.
3. **Caddy como proxy reverso**, com certificado HTTPS automático para o domínio em `APP_DOMAIN`. É o único serviço com portas publicadas (80 e 443).
4. **Segredos em `deploy/.env`**, que existe só no servidor. O repositório tem apenas o `deploy/.env.example`, sem valores.
5. **Container da aplicação sem root**, com limite de memória (768 MB por padrão) e heap proporcional (`MaxRAMPercentage=70`). Falta de memória encerra o processo, e o Docker o reinicia.
6. **`GET /api/health` público**, que responde apenas `UP` (200) ou `DOWN` (503), conforme a conexão com o banco. É usado pelo `HEALTHCHECK` da imagem, e o Caddy só sobe depois que a aplicação está saudável.
7. **Rotação de logs** do Docker (5 arquivos de 10 MB por serviço), para não encher o disco.

## Racional

- Aplicação e banco na mesma máquina eliminam o custo de rede por consulta e não dependem da região escolhida para a VPS.
- Compose é suficiente para uma instância única e deixa o ambiente reproduzível a partir do repositório.
- O Caddy emite e renova o certificado sem tarefa agendada nem configuração extra.
- Um endpoint próprio evita adicionar o Spring Boot Actuator, uma dependência com muito mais superfície do que o necessário aqui.

## Consequências

- Backup, atualização do sistema e do banco e disponibilidade passam a ser responsabilidade do operador. O backup é pré-requisito para a virada.
- O `HEALTHCHECK` não reinicia um container não saudável: o Docker só reinicia quando o processo termina.
- O `/api/health` consulta o banco sem autenticação. Cada chamada usa uma conexão do pool por um instante, e não há limite de requisições.
- O Flyway da versão atual do Spring Boot avisa que o PostgreSQL 18 é mais novo do que o que foi testado por ele (o suporte declarado vai até o 16). As 8 migrations e a suíte de testes passaram no 18.7. Atualizar o Flyway ou o Spring Boot fica fora desta decisão.
- Desenvolvimento e CI continuam no PostgreSQL 16.
- A senha do banco só é aplicada na criação do volume. Trocá-la depois exige `ALTER USER`.

## Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| Manter o banco no Neon | Recoloca a rede entre aplicação e banco |
| Nginx com Certbot | Mais configuração e renovação de certificado à parte |
| Instalar Java e PostgreSQL direto no servidor | Ambiente mais difícil de reproduzir e de reverter |
| Kubernetes ou painel de deploy | Complexidade sem retorno para uma instância única |
