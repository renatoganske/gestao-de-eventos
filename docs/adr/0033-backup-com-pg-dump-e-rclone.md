# ADR-0033: Backup diário com pg_dump e cópia criptografada no Google Drive via rclone

**Data:** 2026-12-01
**Status:** Substituída pela [ADR-0034](0034-backend-typescript-em-workers-com-d1.md): sem VPS, este backup nunca foi adotado

## Contexto

Com o banco na própria VPS ([ADR-0032](0032-hospedagem-em-vps-com-docker-compose.md)), o backup passa a ser responsabilidade do operador. O banco é pequeno, tem um único usuário e contém dados pessoais de clientes. Uma cópia que fique só no servidor se perde junto com ele.

## Decisão

1. **`pg_dump` no formato custom, uma vez por dia**, executado dentro do container do banco (mesma versão do servidor) por um `systemd timer`, às 03:30 de Brasília.
2. **O arquivo só é aceito se puder ser lido por inteiro** (`pg_restore -f /dev/null`).
3. **Cópia no Google Drive com `rclone`** (ferramenta nova), por um remoto `crypt` e com o escopo `drive.file`.
4. **Retenção:** 7 dias na VPS e 30 no Drive. A limpeza só roda depois que o backup novo foi gerado e enviado.
5. **Restauração em um banco separado por padrão.** Trocar o principal exige opção explícita, confirmação digitada e a aplicação parada. O backup é restaurado em um banco temporário, e o atual é renomeado em vez de apagado.
6. **As duas senhas da criptografia ficam no gerenciador de senhas**, fora da VPS.

## Racional

- Um dump lógico diário é suficiente para o volume atual e permite restaurar em qualquer PostgreSQL 18.
- O `rclone` mantém os scripts independentes do destino: trocar o Drive por outro armazenamento é mudar `BACKUP_REMOTE`.
- A criptografia no cliente impede que os dados dos clientes fiquem legíveis na conta do Drive.

## Consequências

- Em caso de perda, volta-se ao último backup: **até um dia de cadastros pode ser perdido**.
- **Não há aviso automático de falha.** A conferência é manual e está no [runbook](../runbooks/vps-setup.md). Um alerta externo fica para uma decisão futura.
- A VPS guarda as senhas da criptografia (apenas ofuscadas) e o acesso aos arquivos do Drive. Quem a invadir pode ler e apagar os backups.
- Perder as senhas e o servidor torna os backups irrecuperáveis.
- A autorização do Google pode ser revogada ou expirar, e o backup passa a falhar até ser refeita.
- O teste dos scripts (`deploy/backup/test/`) não roda no CI.

## Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| Apenas o snapshot da Hostinger | Fica no mesmo fornecedor e não permite restaurar só o banco |
| Cópia manual para o computador pessoal | Depende de alguém lembrar |
| Arquivamento de WAL (recuperação em um ponto no tempo) | Complexidade desproporcional ao volume |
| Enviar sem criptografia | Exporia dados pessoais na conta do Drive |
