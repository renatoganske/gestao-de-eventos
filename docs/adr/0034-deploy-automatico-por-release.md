# ADR-0034: Deploy automático na VPS a cada release

**Data:** 2026-12-01
**Status:** Aceito (o deploy fica desligado até ser ativado)

## Contexto

Com a stack da [ADR-0032](0032-hospedagem-em-vps-com-docker-compose.md) e o backup da [ADR-0033](0033-backup-com-pg-dump-e-rclone.md), falta publicar cada versão na VPS sem passos manuais e sem rodar o GitHub Actions além do necessário. O repositório é público, então os logs do Actions também são.

## Decisão

1. **CI só quando há o que testar.** O `ci.yml` roda em PRs para `develop` e `main` e no push para a `main`, mas não no push para a `develop`. Filtros de caminho limitam a execução a `gestao-de-eventos/**`, `frontend/src/App.tsx` (lido por um teste do backend) e ao próprio workflow. Execuções antigas da mesma branch são canceladas.
2. **Release publica, na mesma execução.** No `release-please.yml`, quando `release_created` é verdadeiro: testes (o `ci.yml`, reutilizado com `workflow_call`), imagem única ([ADR-0031](0031-imagem-unica-frontend-e-backend.md)) no GHCR com a tag `vX.Y.Z` e cache de camadas do Actions, e deploy. Cada etapa só começa se a anterior passar.
3. **Deploy automático.** Não há aprovação extra: o merge do PR de release já é a aprovação. O deploy só roda com a variável de repositório `DEPLOY_ENABLED` igual a `true`.
4. **Chave SSH que executa um único script.** A chave do GitHub entra no `authorized_keys` com `restrict,command="/usr/local/bin/gde-deploy"`. A única entrada aceita é uma versão no formato `vX.Y.Z`. O script é uma cópia instalada fora do clone, pertencente ao root.
5. **O que o `gde-deploy` faz:** busca a tag, baixa a imagem, faz backup (se falhar, para sem mudar nada), troca o clone para a tag, grava `APP_IMAGE` no `deploy/.env`, sobe a aplicação e espera ficar saudável. Se não ficar, volta o clone e a imagem anteriores. **Nunca restaura o banco.**
6. **Logs.** A saída que vai para o Actions tem só mensagens curtas. A saída do backup, do Docker e os logs da aplicação ficam em `~/gde-deploy.log`, no servidor.
7. **Segredos** (`VPS_HOST`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS`) no environment `production`, restrito à branch `main`. A chave do servidor é conferida (`StrictHostKeyChecking=yes`).

## Racional

- O release-please cria a release com o `GITHUB_TOKEN`, que não dispara outros workflows. Ficar no mesmo workflow dispensa token pessoal ou GitHub App.
- Repetir os testes antes de publicar custa cerca de um minuto por release e impede que uma imagem saia enquanto os testes da `main` ainda rodam ou depois de falharem.
- Baixar uma imagem pronta poupa a VPS de compilar frontend e backend.
- Comando forçado limita o estrago de uma chave vazada a pedir o deploy de uma versão que já existe.
- `ssh` puro evita entregar a chave a uma Action de terceiros.

## Consequências

- **A volta automática tem limite.** Ela troca o código, não o banco. Se a versão nova aplicou uma migration que remove, renomeia ou muda o tipo de algo que a versão anterior usa, a anterior não sobe. Migrations devem continuar compatíveis com a versão anterior; quando não for possível, o deploy daquela versão precisa ser planejado.
- A verificação de saúde cobre a subida da aplicação e a conexão com o banco, não o funcionamento das telas.
- A troca de versão tem alguns segundos de indisponibilidade (uma instância só).
- O usuário `deploy` está no grupo `docker`, e o `compose.yml` usado é o da tag publicada: quem consegue colocar código na `main` e gerar uma release controla o servidor.
- Mudanças no `gde-deploy.sh` não se aplicam sozinhas: é preciso reinstalar o script no servidor.
- A chave do deploy pode pedir uma versão antiga. É assim que a volta manual funciona.
- Não há verificação obrigatória nos PRs. Se o job de testes virar obrigatório, os filtros de caminho precisam ser revistos, ou PRs fora deles ficam travados.
- O release passa a testar duas vezes (CI do push na `main` e a etapa antes da imagem). Em repositório público, os runners padrão não são cobrados.
- Os testes do script de deploy (`deploy/release/test/`) rodam com Docker local, fora do CI.

## Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| Aprovação por clique antes do deploy | Segundo clique para uma decisão já tomada no merge do PR de release |
| Compilar a imagem na VPS | Consome memória do servidor em produção |
| Workflow separado disparado pela release | Exigiria token pessoal ou GitHub App |
| Atualização automática por container (Watchtower) | Sem backup antes da troca nem volta em caso de falha |
| Runner próprio na VPS | Em repositório público, permitiria executar código de terceiros no servidor |

Ref.: ADR-0013, ADR-0023, ADR-0031, ADR-0032, ADR-0033.
