# Backup do Omni (PostgreSQL, uploads e configuração)

Rotina diária que grava, em repositórios **restic criptografados**:

| Tag restic | Conteúdo | Origem |
|---|---|---|
| `db` | dump lógico `pg_dump -Fc` (arquivo `omni-db.dump`) | serviço `postgres` do Compose |
| `uploads` | arquivos enviados pela aplicação (imagens de produtos) | volume `omni-production_uploads` |
| `config` | `.env.production` (segredos da aplicação, inclusive a chave que decifra os tokens dos marketplaces) | `/opt/omni/.env.production` |

Não entram: Redis (filas, recriáveis), certificados do Caddy (reemitidos automaticamente) e imagens Docker (reconstruídas pelo deploy).

## Arquivos

| No repositório | Instalado no servidor | Observação |
|---|---|---|
| `omni-backup.sh` | `/usr/local/sbin/omni-backup` | backup + verificação + retenção |
| `omni-backup-restore-test.sh` | `/usr/local/sbin/omni-backup-restore-test` | restauração isolada e descartável |
| `omni-backup.service` / `.timer` | `/etc/systemd/system/` | diário às 05:30 UTC (02:30 Brasília), até 10 min de atraso aleatório |
| `99-omni-backup-motd` | `/etc/update-motd.d/99-omni-backup` | mostra o último resultado ao entrar por SSH |
| `backup.env.example` | `/etc/omni-backup/backup.env` (600) | configuração real, **fora do Git** |
| — | `/etc/omni-backup/restic-password` (600) | senha de criptografia, gerada no servidor, **fora do Git** |

Os arquivos instalados ficam fora de `/opt/omni`, porque o deploy exige o checkout limpo. Para atualizar depois de mudar os scripts no repositório:

```sh
install -m 700 deploy/backup/omni-backup.sh /usr/local/sbin/omni-backup
install -m 700 deploy/backup/omni-backup-restore-test.sh /usr/local/sbin/omni-backup-restore-test
install -m 644 deploy/backup/omni-backup.service deploy/backup/omni-backup.timer /etc/systemd/system/
install -m 755 deploy/backup/99-omni-backup-motd /etc/update-motd.d/99-omni-backup
systemctl daemon-reload
```

## Onde ficam as cópias

- **Local (na VPS):** `/var/backups/omni/restic` (criptografado).
- **Externa (empurrada pela VPS):** repositório definido em `OFFSITE_REPOSITORY` no `backup.env`. Vazio significa que a VPS não envia para fora, e o status fica `OK_LOCAL_ONLY`.
- **Notebook (puxada pelo notebook):** cópia independente em `~/Backups/Omni/restic`, com senha própria. Veja [Cópia no notebook](#cópia-no-notebook). Ela não altera o status da VPS.
- **Temporário:** o dump é gerado em `/var/backups/omni/staging` e apagado depois do envio.
- **Dumps antigos:** os dumps manuais antigos em `/var/backups/omni/*.dump` não fazem parte da rotina e não são apagados por ela.

**A senha `/etc/omni-backup/restic-password` precisa ter uma cópia fora da VPS** (gerenciador de senhas). Sem ela, nenhum backup pode ser lido.

## Como funciona cada execução

1. Uma trava (`flock /run/omni-backup.lock`) impede execuções simultâneas.
2. O script exige espaço livre mínimo (`MIN_FREE_MB`, padrão 2048 MB); se faltar, falha com mensagem clara.
3. `pg_dump -Fc` roda dentro do contêiner do PostgreSQL: é consistente e não copia arquivos internos do banco.
4. O dump é validado com `pg_restore --list`; ele precisa listar dados de tabelas.
5. O envio para cada repositório segue a ordem backup → `restic check` → retenção. A retenção só roda se o backup e a verificação daquele repositório deram certo.
6. Retenção: `--keep-daily 7 --keep-weekly 4 --keep-monthly 6`, separada por tag. Nas primeiras semanas, o restic 0.16 mantém também o snapshot mais antigo para completar a política.
   **Hoje a retenção está desligada na VPS:** o drop-in `/etc/systemd/system/omni-backup.service.d/10-sem-retencao.conf` roda o script com `--no-retention`. Antes de religá-la, faça um `forget --dry-run` (com `--no-lock`, saída para arquivo) e confira o que seria removido.
7. Depois do backup local, o script confere as permissões de leitura do repositório (veja [Acesso de leitura](#acesso-de-leitura-na-vps)). Se o grupo `omni-backup-read` existir e algo estiver fora do padrão, a execução falha. `omni-backup --check-permissions` faz só essa conferência, sem backup.
8. O resultado é gravado em `/var/lib/omni-backup/status`, sem segredos. Qualquer erro marca `FAILED`, sai com código diferente de zero (o systemd registra como falha) e aparece no aviso de login.

## Comandos

```sh
cat /var/lib/omni-backup/status                     # último resultado
systemctl list-timers omni-backup.timer             # próxima execução
journalctl -u omni-backup -n 50 --no-pager          # log das execuções
systemctl start omni-backup                         # backup manual (mesmo fluxo do timer)
omni-backup-restore-test                            # teste de restauração isolado
cat /var/lib/omni-backup/restore-test.log           # resultado do último teste
RESTIC_PASSWORD_FILE=/etc/omni-backup/restic-password restic -r /var/backups/omni/restic snapshots
```

Faça o teste de restauração pelo menos uma vez por mês e depois de mudar a rotina. Ele:

- restaura o último backup num contêiner `postgres:17-alpine` **sem rede** e num diretório temporário;
- confere tabelas, a última migration, as contagens e os checksums dos uploads;
- remove tudo ao final, inclusive o volume anônimo do contêiner (`docker rm -fv` só no ID que o próprio teste criou). Se a limpeza falhar, o teste termina com erro.

## Restauração (exige aprovação e cuidado)

Antes de qualquer restauração real:

1. Rode `omni-backup-restore-test`.
2. Escolha o snapshot (`restic snapshots`).
3. Se o banco atual ainda estiver de pé, rode `systemctl start omni-backup` para guardar o estado atual.

**As etapas marcadas com ⚠ sobrescrevem dados ou causam indisponibilidade.**

```sh
export RESTIC_PASSWORD_FILE=/etc/omni-backup/restic-password R=/var/backups/omni/restic
T=$(mktemp -d /var/tmp/omni-restore.XXXXXX)
restic -r $R restore <snapshot-db> --target $T/db        # gera $T/db/omni-db.dump
cd /opt/omni
./deploy/compose.sh stop api                             # ⚠ aplicação fica fora do ar
docker cp $T/db/omni-db.dump "$(./deploy/compose.sh ps -q postgres)":/tmp/omni-db.dump
./deploy/compose.sh exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'   # ⚠ apaga o banco atual
./deploy/compose.sh exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error /tmp/omni-db.dump && rm /tmp/omni-db.dump'
./deploy/compose.sh up -d api
```

**Uploads:** restaure para um diretório temporário e copie de volta sem apagar nada que já exista:

```sh
restic -r $R restore <snapshot-uploads> --target $T/up
rsync -a $T/up/var/lib/docker/volumes/omni-production_uploads/_data/ /var/lib/docker/volumes/omni-production_uploads/_data/   # ⚠ sobrescreve arquivos de mesmo nome
```

**Configuração:** restaure para um diretório temporário, compare com o atual e só então substitua.

```sh
restic -r $R restore <snapshot-config> --target $T/cfg
diff <(sed 's/=.*//' $T/cfg/opt/omni/.env.production) <(sed 's/=.*//' /opt/omni/.env.production)
```

**VPS nova:**

1. Instale Docker e restic.
2. Clone o repositório em `/opt/omni`.
3. Restaure o `.env.production` a partir da cópia do notebook (veja [Recuperação a partir do notebook](#recuperação-a-partir-do-notebook)).
4. Rode `./deploy/compose.sh up -d postgres redis`.
5. Restaure banco e uploads como acima.
6. Rode `./deploy/compose.sh up -d`.

Ao final, apague `$T`.

## Cópia no notebook

O notebook **puxa** uma cópia dos backups uma vez por dia. A VPS não envia nada e o notebook não abre nenhuma porta.

```
VPS (backup 02:30 Brasília) ──SFTP somente leitura── notebook (12:00) ── ~/Backups/Omni/restic
```

- O repositório do notebook é **independente**: senha própria, travas próprias, retenção própria (hoje desligada).
- A origem é lida sempre com `--no-lock`; a VPS não recebe nenhuma gravação.
- O restic grava, em cada snapshot copiado, o ID da origem no campo `original`. Os IDs dos dois lados são diferentes; para comparar, use `original`, horário, `tree`, host, caminhos e tags.

### Acesso de leitura na VPS

| Item | Configuração |
|---|---|
| Usuário | `omni-backup-pull` (UID 987, grupo `omni-backup-read`), shell `nologin`, sem senha utilizável, sem sudo |
| Permissões | `/var/backups/omni` em `710 root:omni-backup-read`; `restic/` com pastas `2750` e arquivos `0440`, grupo `omni-backup-read`. Os dumps antigos e `staging/` continuam só do root |
| SSH | bloco `Match User omni-backup-pull` no fim de `/etc/ssh/sshd_config`: chroot em `/var/backups/omni`, `ForceCommand internal-sftp -R -d /restic`, só chave pública, sem TTY e sem encaminhamentos |
| Chave autorizada | `/etc/ssh/authorized_keys/omni-backup-pull` (root, 644), com a opção `restrict` |

O UID 987 foi escolhido de propósito: o 999 é usado pelo Redis dentro do contêiner, e o Docker não remapeia usuários.

### Arquivos

| No repositório | Instalado no notebook | Observação |
|---|---|---|
| `notebook/omni-backup-copy.sh` | `~/.local/bin/omni-backup-copy` (700) | cópia + verificação + comparação |
| `notebook/omni-backup-copy.service` / `.timer` | `~/.config/systemd/user/` | diário às 12:00, com recuperação de execução perdida |
| `notebook/omni-backup-copy-falha.service` | `~/.config/systemd/user/` | aviso na área de trabalho quando a cópia falha |
| — | `~/.ssh/omni_backup_pull` (600) | chave exclusiva, sem passphrase, **fora do Git** |
| — | chaveiro do GNOME | as duas senhas do restic, **fora do Git** |
| — | `~/.local/state/omni-backup/status` | último resultado, sem segredos |

### Configuração (uma vez)

1. Chave exclusiva e acesso ao servidor:

   ```sh
   ssh-keygen -t ed25519 -N '' -C omni-backup-notebook -f ~/.ssh/omni_backup_pull
   ```

   Em `~/.ssh/config`:

   ```
   Host omni-backup
       HostName <IP da VPS>
       User omni-backup-pull
       IdentityFile ~/.ssh/omni_backup_pull
       IdentitiesOnly yes
       IdentityAgent none
       StrictHostKeyChecking yes
       HostKeyAlgorithms ssh-ed25519
       BatchMode yes
       ConnectTimeout 15
       ServerAliveInterval 30
   ```

   **Antes de confiar no servidor**, confira a impressão digital pelo Web Console da Hostinger (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`) e compare com `ssh-keygen -l -F <IP da VPS>`. Não desligue o `StrictHostKeyChecking`.

   Na VPS, como root, autorize só a chave pública:

   ```sh
   printf 'restrict %s\n' "$(cat omni_backup_pull.pub)" > /etc/ssh/authorized_keys/omni-backup-pull
   chmod 644 /etc/ssh/authorized_keys/omni-backup-pull
   ```

2. Senhas: guarde as duas no Bitwarden (`Omni – Restic VPS` e `Omni – Restic notebook`, **diferentes**). Depois grave no chaveiro, digitando ou colando no terminal (nada vai para o histórico):

   ```sh
   sudo apt install --no-install-recommends libsecret-tools
   secret-tool store --label='Omni backup - VPS' app omni-backup repo vps
   secret-tool store --label='Omni backup - notebook' app omni-backup repo notebook
   ```

3. Repositório local e primeira cópia:

   ```sh
   export RESTIC_PASSWORD_COMMAND='secret-tool lookup app omni-backup repo notebook'
   export RESTIC_FROM_PASSWORD_COMMAND='secret-tool lookup app omni-backup repo vps'
   mkdir -m 700 ~/Backups/Omni
   restic init -r ~/Backups/Omni/restic --from-repo sftp:omni-backup:/restic --copy-chunker-params --no-lock
   restic copy -r ~/Backups/Omni/restic --from-repo sftp:omni-backup:/restic --no-lock
   restic check -r ~/Backups/Omni/restic --read-data
   ```

4. Automação:

   ```sh
   install -Dm 700 deploy/backup/notebook/omni-backup-copy.sh ~/.local/bin/omni-backup-copy
   install -Dm 644 -t ~/.config/systemd/user deploy/backup/notebook/omni-backup-copy*.service deploy/backup/notebook/omni-backup-copy.timer
   systemctl --user daemon-reload
   systemctl --user enable --now omni-backup-copy.timer
   ```

### Como funciona cada execução

1. Uma trava (`~/.local/state/omni-backup/lock`) impede execuções simultâneas; a segunda sai sem fazer nada.
2. Se `~/Backups/Omni/restic` não existir, falha. O script **nunca** cria o repositório sozinho.
3. Confere se o chaveiro está desbloqueado, se a VPS responde e se não há operação em andamento no repositório da VPS (`list locks`).
4. `restic copy --no-lock` (sem trava só na origem) → `restic check --read-data` no notebook.
5. Confere que **todo** snapshot da origem existe no notebook com o mesmo conteúdo e que **nenhum** snapshot local sumiu.
6. Se o backup mais novo da VPS tiver mais de 36 h, a cópia é feita, mas a execução termina como falha, para avisar que a VPS parou de fazer backup.

| Situação | Resultado |
|---|---|
| Sem internet, VPS fora do ar, chaveiro bloqueado, operação em andamento na VPS | `ADIADO` (código 75): nova tentativa a cada 15 min, até 8 tentativas em 12 h; só então aparece o aviso |
| Chave recusada ou servidor com identidade diferente | `FAILED` imediato, sem nova tentativa. Não force: investigue |
| Senha errada, erro de integridade, snapshot faltando ou sumido | `FAILED` imediato, com aviso |
| Notebook desligado ou suspenso às 12:00 | a execução acontece ao voltar (`Persistent=true`) |

O timer é **de usuário**: ele precisa do chaveiro da sessão gráfica. Por isso só roda com você logado. Login por digital não desbloqueia o chaveiro; nesse caso a execução fica adiada até o desbloqueio.

### Operação

```sh
cat ~/.local/state/omni-backup/status                      # último resultado
systemctl --user list-timers omni-backup-copy.timer        # próxima execução
journalctl --user -u omni-backup-copy -n 60 --no-pager     # log
systemctl --user start --no-block omni-backup-copy         # execução manual pelo serviço (com novas tentativas)
~/.local/bin/omni-backup-copy                              # execução manual direta (uma tentativa)
systemctl --user reset-failed omni-backup-copy             # depois de corrigir uma falha
export RESTIC_PASSWORD_COMMAND='secret-tool lookup app omni-backup repo notebook'
restic -r ~/Backups/Omni/restic snapshots                  # snapshots locais
```

Sem `--no-block`, o `systemctl --user start` espera até o fim, inclusive pelas novas tentativas.

### Diagnóstico

| Sintoma | O que fazer |
|---|---|
| `ADIADO chaveiro bloqueado` | desbloqueie o chaveiro (entrar com senha resolve) |
| `ADIADO sem conexão com a VPS` | `sftp omni-backup` mostra o erro real |
| `FAILED ... mudou de identidade` | **não aceite a chave nova sem conferir** a impressão digital pelo Web Console |
| `FAILED ... recusou a chave` | confira `/etc/ssh/authorized_keys/omni-backup-pull` na VPS |
| `FAILED ... sem backup novo há mais de 36h` | veja `cat /var/lib/omni-backup/status` e `journalctl -u omni-backup` na VPS |
| `FAILED erro na linha N` | `journalctl --user -u omni-backup-copy`. Senha errada no chaveiro aparece como erro do restic |
| repositório local danificado | `restic check --read-data`; nunca rode `repair` nem `prune` sem um plano |

### Recuperação a partir do notebook

Use sempre uma pasta em memória: o disco do notebook não é criptografado e a configuração contém segredos.

```sh
export RESTIC_REPOSITORY=~/Backups/Omni/restic
export RESTIC_PASSWORD_COMMAND='secret-tool lookup app omni-backup repo notebook'
restic snapshots                                           # escolha os snapshots
W=$(mktemp -d /dev/shm/omni-restore.XXXXXX)
restic restore <snapshot-db>      --target $W/db  --verify  # $W/db/omni-db.dump
restic restore <snapshot-uploads> --target $W/up  --verify
restic restore <snapshot-config>  --target $W/cfg --verify  # $W/cfg/opt/omni/.env.production
```

Para conferir o dump sem tocar em nenhum banco real, use um contêiner descartável **sem rede** e com os dados em memória:

```sh
C=omni-restore-local
docker run -d --name $C --network none --tmpfs /var/lib/postgresql/data:rw,size=1g \
  -e POSTGRES_USER=restore_test -e POSTGRES_DB=restore_test -e POSTGRES_HOST_AUTH_METHOD=trust \
  -v $W/db:/restore:ro postgres:17-alpine
until docker exec $C pg_isready -h 127.0.0.1 -U restore_test; do sleep 1; done
docker exec $C pg_restore -U restore_test -d restore_test --no-owner --no-privileges --exit-on-error /restore/omni-db.dump
docker exec $C psql -U restore_test -d restore_test -Atc 'select name from migrations order by id desc limit 1'
docker rm -fv $C
chmod -R u+rwX $W && rm -rf -- $W
```

Para uma VPS nova, envie dump, uploads e `.env.production` por `scp` e siga [Restauração](#restauração-exige-aprovação-e-cuidado). A senha `Omni – Restic notebook` do Bitwarden abre esta cópia mesmo sem o chaveiro: rode o `restic` sem `RESTIC_PASSWORD_COMMAND` e ele pede a senha.

| Perda | Recuperação |
|---|---|
| Notebook | os backups seguem na VPS (senha `Omni – Restic VPS`). Pelo Web Console da Hostinger, revogue a chave de cópia e a de root do notebook perdido |
| VPS | o notebook tem banco, uploads e configuração; o código está no GitHub |
| Senha de um repositório, inclusive no Bitwarden | aquele repositório fica ilegível para sempre |

### Revogar o acesso do notebook

Na VPS, como root (vale para novas conexões imediatamente; não precisa de reload):

```sh
rm /etc/ssh/authorized_keys/omni-backup-pull
```

No notebook:

```sh
systemctl --user disable --now omni-backup-copy.timer
rm ~/.ssh/omni_backup_pull ~/.ssh/omni_backup_pull.pub       # e o bloco "Host omni-backup" do ~/.ssh/config
secret-tool clear app omni-backup repo vps                   # se o notebook não for mais usado
```

Para trocar a chave, gere uma nova e autorize-a antes de apagar a antiga. A cópia local (`~/Backups/Omni`) só deve ser apagada por decisão explícita.

### Retenção futura (não aplicada)

Proposta para o notebook: `--keep-daily 14 --keep-weekly 8 --keep-monthly 12 --group-by host,tags`. A retenção do notebook **nunca deve ser menor** que a da VPS (7/4/6): se a limpeza local apagar algo que a VPS ainda tem, a próxima cópia traz de volta. Antes de aplicar, rode `forget --dry-run` e confira a lista.

## Backup da Hostinger (camada complementar)

O backup da VPS feito pela Hostinger é **complementar**:

- é semanal;
- cobre o disco inteiro;
- fica no mesmo provedor.

Ele **não substitui** este backup independente do banco e dos uploads. **Não restaure um backup completo da VPS**: isso substitui todo o servidor pelo estado daquela data.

Para conferir no hPanel:

1. Abra **VPS** e selecione o servidor.
2. No menu lateral, abra **Snapshots e Backups** (Backups & Monitoring, conforme a versão do painel).
3. Em **Backups**, confira se há backups automáticos semanais listados e a data do último.
4. Veja se o plano oferece backups diários como adicional pago e qual o preço. Não contrate sem decisão.
5. **Snapshots** são manuais: há um por vez, ele expira depois de alguns dias e um novo substitui o anterior. São úteis antes de mudanças grandes no servidor.
