# Runbook: preparar a VPS e configurar o backup

Decisões: [ADR-0032](../adr/0032-hospedagem-em-vps-com-docker-compose.md) (hospedagem), [ADR-0033](../adr/0033-backup-com-pg-dump-e-rclone.md) (backup) e [ADR-0034](../adr/0034-deploy-automatico-por-release.md) (deploy). Considera **Ubuntu LTS**.

**Não coloque dados reais no servidor antes de concluir a seção 8** (restauração testada). A migração dos dados é outra etapa.

Nunca envie senhas, chaves privadas ou o conteúdo de `.env` e `rclone.conf` em chat, issue, commit ou PR. O repositório é público.

Substitua `IP_DA_VPS` e `app.seudominio.com.br` pelos seus valores. Cada bloco diz onde rodar.

## 1. Chave SSH

**Na sua máquina (PowerShell).** Se já tiver uma chave, pule a primeira linha. Defina uma frase-senha quando ele pedir.

```powershell
ssh-keygen -t ed25519
Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub
```

Copie a linha que apareceu. Ela é a chave **pública** (o arquivo sem `.pub` é a privada e não sai da sua máquina).

## 2. Usuário de deploy

**Na VPS, como root** (pelo SSH ou pelo terminal do painel da Hostinger):

```bash
adduser deploy
usermod -aG sudo deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
nano /home/deploy/.ssh/authorized_keys   # cole a chave publica, em uma linha
chown deploy:deploy /home/deploy/.ssh/authorized_keys
chmod 600 /home/deploy/.ssh/authorized_keys
```

Guarde a senha do `deploy` no gerenciador de senhas; ela é usada pelo `sudo`.

**Em um terminal novo, sem fechar o do root**, confirme que o acesso funciona:

```powershell
ssh deploy@IP_DA_VPS
```

```bash
sudo whoami    # deve responder: root
```

## 3. Desativar senha e root no SSH

> **PARE.** Só continue se o passo anterior funcionou. Deixe uma sessão aberta até o fim desta seção. Se algo der errado, o terminal do painel da Hostinger ainda dá acesso.

**Na VPS, como `deploy`.** O nome começa com `00` porque o SSH usa o primeiro valor que encontra, e imagens de nuvem costumam trazer um arquivo que libera senha.

```bash
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n' | sudo tee /etc/ssh/sshd_config.d/00-gde-hardening.conf
sudo sshd -t && sudo systemctl restart ssh
sudo sshd -T | grep -E '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin) '
```

Os três devem aparecer como `no`. Abra outra sessão com `ssh deploy@IP_DA_VPS` para confirmar antes de fechar a antiga.

## 4. Firewall e atualizações

**Na VPS.** Libere o SSH **antes** de ligar o firewall.

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw enable
sudo ufw status verbose
```

Se o painel da Hostinger tiver um firewall ativo, libere as mesmas portas lá.

O Docker publica portas por fora do `ufw`. A proteção do banco é o `compose.yml` não publicar a porta dele: não adicione `ports` ao serviço `db`.

```bash
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades   # responda "Yes"
```

As atualizações automáticas não reiniciam o servidor sozinhas por padrão. Quando existir `/var/run/reboot-required`, reinicie com `sudo reboot`.

## 5. Docker

**Na VPS.** Comandos da [documentação oficial](https://docs.docker.com/engine/install/ubuntu/); se divergirem, siga a documentação.

```bash
sudo apt install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker deploy
```

Saia e entre de novo no SSH para o grupo valer.

**Atenção:** quem está no grupo `docker` tem, na prática, poderes de administrador do servidor. Proteja a chave SSH do `deploy` como protegeria a do root.

## 6. Domínio e aplicação

1. No painel de DNS do domínio, crie um registro **A** de `app.seudominio.com.br` para o `IP_DA_VPS`. Só crie um registro AAAA se o IPv6 da VPS estiver funcionando.
2. **Na VPS:**

```bash
cd ~
# enquanto estes arquivos nao chegarem na main, use a branch develop
git clone --branch develop https://github.com/renatoganske/gestao-de-eventos.git
cd gestao-de-eventos
cp deploy/.env.example deploy/.env
chmod 600 deploy/.env
```

> **PARE: crie as senhas da aplicação agora.** No gerenciador de senhas, guarde a senha do banco, o `JWT_SECRET` e a senha do administrador. Os dois primeiros podem ser gerados com os comandos escritos no próprio `.env.example`. São senhas **novas**, diferentes das usadas no Render e no Neon.

```bash
nano deploy/.env                                   # preencha, incluindo APP_DOMAIN
docker compose -f deploy/compose.yml up -d --build
docker compose -f deploy/compose.yml ps            # app deve ficar "healthy"
curl https://app.seudominio.com.br/api/health      # {"status":"UP"}
```

A primeira build compila o frontend e o backend no servidor e demora alguns minutos. Se ela for interrompida por falta de memória, pare e avalie o plano da VPS.

Abra o endereço no navegador: o certificado deve ser válido, sem aviso, e o login deve funcionar. Se o certificado não sair, confira o DNS e as portas 80 e 443 e veja `docker compose -f deploy/compose.yml logs caddy`.

Depois do primeiro login, apague o valor de `ADMIN_PASSWORD` no `.env` e rode o `up -d` de novo.

## 7. Backup criptografado no Google Drive

**Na VPS:**

```bash
sudo apt install -y rclone
```

> **PARE: crie as duas senhas do backup antes de rodar o `rclone config`.**
> No gerenciador de senhas, crie e **salve** duas senhas aleatórias diferentes, com 32 caracteres ou mais: a **senha** e o **salt** (`password2`).
> Elas precisam existir fora da VPS. **Se você perder as senhas e o servidor, nenhum backup poderá ser recuperado.** Digite-as só quando o `rclone` pedir, nunca dentro de um comando.

Rode `rclone config` e crie **dois** remotos. Os textos das perguntas mudam um pouco entre versões.

**Remoto 1, o Drive:**

| Pergunta | Resposta |
|---|---|
| nome | `gdrive` |
| tipo | `drive` (Google Drive) |
| client_id / client_secret | os seus, criados conforme [este guia do rclone](https://rclone.org/drive/#making-your-own-client-id) |
| scope | `drive.file` (acesso só aos arquivos que o rclone criar) |
| autorização | a VPS não tem navegador: siga [configuração remota](https://rclone.org/remote_setup/) |

**Guarde também o `client_id` e o `client_secret` no gerenciador.** Com o escopo `drive.file`, o acesso aos arquivos é ligado ao aplicativo que os criou: com outro `client_id`, o rclone não os enxerga (daria para baixá-los pelo site do Drive e descriptografar com as duas senhas).

No projeto do Google Cloud, deixe o app OAuth como **publicado ("In production")**. Em modo de teste, o Google expira a autorização em 7 dias e o backup passa a falhar.

**Remoto 2, a criptografia:**

| Pergunta | Resposta |
|---|---|
| nome | `gde-backup` |
| tipo | `crypt` |
| remote | `gdrive:gestao-de-eventos-backups` |
| nomes de arquivo | criptografar (`standard`) |
| password | digite a senha guardada |
| password2 (salt) | digite o salt guardado |

O `rclone.conf` guarda as senhas apenas **ofuscadas**, o que é reversível. Quem controlar o servidor consegue lê-las; a criptografia protege contra o acesso só ao Drive.

```bash
chmod 600 ~/.config/rclone/rclone.conf
cd ~/gestao-de-eventos
sudo cp deploy/backup/gde-backup.env.example /etc/gde-backup.env
sudo cp deploy/systemd/gde-backup.service deploy/systemd/gde-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now gde-backup.timer
sudo systemctl start gde-backup.service            # primeiro backup agora
journalctl -u gde-backup.service -n 30 --no-pager  # deve terminar em "backup concluido"
rclone lsl gde-backup:                             # o arquivo deve aparecer
systemctl list-timers gde-backup.timer             # proxima execucao (03:30 de Brasilia)
```

## 8. Testar a restauração com o que está no Drive

Este teste usa **só as senhas do gerenciador**, para provar que elas servem se o servidor for perdido.

1. Crie uma configuração separada: `RCLONE_CONFIG=/tmp/rclone-teste.conf rclone config`. Crie de novo os dois remotos, digitando as senhas, o `client_id` e o `client_secret` a partir do gerenciador.
2. Baixe, restaure no banco de conferência e compare:

```bash
cd ~/gestao-de-eventos
mkdir -m 700 /tmp/restauracao
RCLONE_CONFIG=/tmp/rclone-teste.conf rclone copy gde-backup: /tmp/restauracao
bash deploy/backup/restore.sh "$(ls /tmp/restauracao/db-*.dump | sort | tail -1)"
diff <(bash deploy/backup/table-counts.sh) <(bash deploy/backup/table-counts.sh restore_check) && echo "contagens iguais"
```

Com o sistema em uso, registros criados depois do backup aparecem como diferença.

3. Apague os arquivos do teste:

```bash
rm -rf /tmp/restauracao /tmp/rclone-teste.conf
docker compose -f deploy/compose.yml exec -T db sh -c 'dropdb -U "$POSTGRES_USER" restore_check'
```

## 9. Deploy automático

A cada release, o GitHub testa, gera a imagem, publica no GHCR e, quando ativado, manda a VPS atualizar ([ADR-0034](../adr/0034-deploy-automatico-por-release.md)).

**Antes de começar:** conclua as seções anteriores. É preciso que a `main` já tenha a pasta `deploy/` com o script de deploy.

### 9.1. Instalar o script

**Na VPS, como `deploy`:**

```bash
cd ~/gestao-de-eventos
git fetch origin
git checkout main && git pull
sudo install -m 755 -o root -g root deploy/release/gde-deploy.sh /usr/local/bin/gde-deploy
```

O script fica fora do repositório de propósito: atualizar o clone não muda o que a chave do GitHub executa. Quando o script mudar, repita o `install`. Depois do primeiro deploy, o clone fica parado em uma tag e o `git pull` deixa de funcionar: nesse caso, use `git fetch --tags` e `git checkout vX.Y.Z` no lugar.

### 9.2. Chave exclusiva do GitHub

**Na sua máquina.** É uma chave nova, só para o deploy. Quando pedir a frase-senha, tecle Enter duas vezes: o GitHub não tem como digitá-la.

```powershell
ssh-keygen -t ed25519 -C gde-deploy -f $env:USERPROFILE\.ssh\gde_deploy
```

```powershell
Get-Content $env:USERPROFILE\.ssh\gde_deploy.pub
```

**Na VPS,** abra `~/.ssh/authorized_keys` e acrescente **uma linha nova**: o texto abaixo, um espaço e a chave pública copiada. Não altere a linha da sua chave pessoal.

```text
restrict,command="/usr/local/bin/gde-deploy"
```

**Na sua máquina,** confirme que a chave não faz mais nada. A resposta deve ser `ERRO: informe uma versao no formato vX.Y.Z`:

```powershell
ssh -i $env:USERPROFILE\.ssh\gde_deploy -o IdentitiesOnly=yes deploy@IP_DA_VPS "ls"
```

Se aparecer a lista de arquivos, a restrição não está valendo: remova a linha e refaça.

### 9.3. Configurar o GitHub

No repositório, em **Settings → Environments**, crie ou abra `production`. Em **Deployment branches and tags**, escolha **Selected branches and tags** e libere só a `main`. Crie estes **secrets do environment** (não do repositório):

| Secret | Conteúdo |
|---|---|
| `VPS_HOST` | endereço da VPS |
| `VPS_SSH_KEY` | conteúdo inteiro do arquivo `gde_deploy` (a chave **privada**) |
| `VPS_KNOWN_HOSTS` | o endereço, igual ao de `VPS_HOST`, um espaço e a saída de `cat /etc/ssh/ssh_host_ed25519_key.pub`, rodado na VPS |

> **PARE:** a chave privada só vai para o campo do secret no GitHub. Nunca a cole em chat, issue, commit ou arquivo do repositório. Depois de salvar o secret, apague o arquivo `gde_deploy` da sua máquina; se precisar de outra chave, gere um par novo.

O deploy usa a porta 22.

### 9.4. Primeira publicação

1. Faça o merge de um PR de release. Com o deploy ainda desligado, o GitHub só testa e publica a imagem.
2. Abra o pacote `gestao-de-eventos` no seu perfil do GitHub (**Packages**) e confira a visibilidade. Se estiver privado, mude para público em **Package settings**, para a VPS baixar sem login. A imagem não contém segredos.
3. **Na VPS,** faça o primeiro deploy à mão, com a versão publicada:

```bash
gde-deploy vX.Y.Z
```

4. Confira o sistema no navegador.
5. Ative o automático: em **Settings → Secrets and variables → Actions → Variables**, crie a variável de repositório `DEPLOY_ENABLED` com valor `true`. Para desligar, apague a variável.

O acesso do GitHub à VPS só é comprovado no primeiro deploy automático: acompanhe essa execução.

### 9.5. Quando o deploy falhar

O log do GitHub mostra só o resumo. O detalhe está na VPS:

```bash
tail -n 300 ~/gde-deploy.log
```

Esse log pode ter trechos do log da aplicação: não o copie para issue ou PR sem conferir.

Corrigida a causa, use **Re-run failed jobs** na execução do GitHub ou rode `gde-deploy vX.Y.Z` na VPS.

### 9.6. Voltar para uma versão anterior

Se a versão nova não subir, o script volta sozinho para a anterior. Se ela subir, mas tiver um defeito:

> **PARE antes de voltar:** confira se a versão com defeito trouxe migration nova (`gestao-de-eventos/src/main/resources/db/migration/`). Voltar a imagem **não desfaz o banco**. Se a migration removeu, renomeou ou mudou o tipo de algo, a versão anterior não vai funcionar; o caminho é publicar uma correção. Restaurar o backup apaga o que foi cadastrado depois dele.

**Na VPS,** informe a versão anterior. O script faz um backup antes:

```bash
gde-deploy vA.B.C
```

Só dá para voltar a versões que tenham imagem publicada no GHCR, ou seja, geradas a partir do deploy automático. A próxima release volta a ser publicada automaticamente.

## Rotina

**Conferir o backup.** Não há aviso automático de falha. Confira **toda semana**:

```bash
systemctl status gde-backup.service --no-pager
journalctl -u gde-backup.service --since "-7 days" --no-pager | grep -E "concluido|ERRO|Failed"
rclone lsl gde-backup:
```

Repita a seção 8 de tempos em tempos e depois de mudar o PostgreSQL ou o `rclone`.

O Drive manda os arquivos removidos pela retenção para a lixeira, então eles podem continuar lá por um tempo.

**Voltar o banco principal para um backup** (somente em caso de necessidade):

```bash
docker compose -f deploy/compose.yml stop app
bash deploy/backup/restore.sh CAMINHO_DO_ARQUIVO.dump --overwrite-main
docker compose -f deploy/compose.yml up -d
```

O banco anterior não é apagado: fica como `<banco>_antes_<data>`. Depois de confirmar que está tudo certo, remova-o para liberar espaço.

**Atualizar a aplicação:** com o deploy automático ativo (seção 9), basta o merge do PR de release. Antes disso, faça um backup, depois `git pull` e `docker compose -f deploy/compose.yml up -d --build`. Depois do primeiro `gde-deploy`, não use mais o `--build`: o `APP_IMAGE` do `.env` passa a apontar para a imagem publicada.

**Liberar espaço:** cada deploy deixa uma imagem no servidor. De tempos em tempos, remova as imagens sem uso criadas há mais de 30 dias (as publicadas podem ser baixadas de novo):

```bash
docker image prune -a --filter "until=720h"
```
