#!/usr/bin/env bash
# Copia os snapshots do Omni da VPS (SFTP somente leitura) para o repositório
# restic local e confere o resultado. Nunca executa forget, prune nem unlock.
# Saída: 0 = OK; 75 = falha temporária (o systemd tenta de novo); 1 = falha.
set -Eeuo pipefail
umask 077

SRC=sftp:omni-backup:/restic
DST=$HOME/Backups/Omni/restic
STATE=${XDG_STATE_HOME:-$HOME/.local/state}/omni-backup
MAX_AGE_HOURS=36
export RESTIC_PASSWORD_COMMAND='secret-tool lookup app omni-backup repo notebook'
export RESTIC_FROM_PASSWORD_COMMAND='secret-tool lookup app omni-backup repo vps'

mkdir -p "$STATE"
exec 9>"$STATE/lock"
flock -n 9 || { echo "Outra cópia em execução; nada a fazer"; exit 0; }

TMP=$(mktemp -d)
trap 'rm -rf -- "$TMP"' EXIT
finish() { # código situação mensagem
  trap - ERR
  echo "$(date -u +%FT%TZ) $2 $3" | tee "$STATE/status"
  exit "$1"
}
trap 'finish 1 FAILED "erro na linha $LINENO; veja: journalctl --user -u omni-backup-copy"' ERR

# A origem é sempre aberta sem trava: o usuário da VPS só pode ler.
src() { RESTIC_PASSWORD_COMMAND=$RESTIC_FROM_PASSWORD_COMMAND restic -r "$SRC" --no-lock "$@"; }
dst() { restic -r "$DST" "$@"; }

# O repositório local nunca é criado aqui: se sumiu, é preciso investigar.
[[ -f $DST/config ]] || finish 1 FAILED "repositório local não encontrado em $DST"

locked=$(busctl --user get-property org.freedesktop.secrets /org/freedesktop/secrets/aliases/default \
  org.freedesktop.Secret.Collection Locked 2>/dev/null || true)
[[ $locked == "b false" ]] || finish 75 ADIADO "chaveiro bloqueado ou indisponível"

if ! ssh -o BatchMode=yes omni-backup -s sftp </dev/null >/dev/null 2>"$TMP/ssh"; then
  grep -qE 'Host key verification failed|IDENTIFICATION HAS CHANGED|Permission denied' "$TMP/ssh" &&
    finish 1 FAILED "a VPS recusou a chave ou mudou de identidade; não force, investigue"
  finish 75 ADIADO "sem conexão com a VPS"
fi

src -q list locks >"$TMP/locks"
[[ ! -s $TMP/locks ]] || finish 75 ADIADO "há uma operação em andamento no repositório da VPS"

src snapshots --json >"$TMP/src.json"
dst snapshots --json >"$TMP/before.json"
dst copy --from-repo "$SRC" --no-lock
dst check --read-data
dst snapshots --json >"$TMP/after.json"

# Cada snapshot da origem precisa existir no destino com o mesmo conteúdo, e
# nenhum snapshot que já estava no destino pode ter sumido.
result=$(python3 - "$TMP" "$MAX_AGE_HOURS" <<'PY'
import datetime, json, sys
load = lambda n: json.load(open(f"{sys.argv[1]}/{n}.json")) or []
src, before, after = load("src"), load("before"), load("after")
key = lambda s, i: (i, s["time"], s["tree"], s["hostname"], tuple(s["paths"]), tuple(s.get("tags") or []))
have = {key(s, s.get("original", s["id"])) for s in after}
missing = [s["short_id"] for s in src if key(s, s.get("original", s["id"])) not in have]
lost = {s["id"] for s in before} - {s["id"] for s in after}
if not src or missing or lost:
    sys.exit(f"origem={len(src)} faltando={missing} sumiram={sorted(lost)}")
newest = max(s["time"] for s in src)[:19]  # a VPS grava em UTC
now = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
age = (now - datetime.datetime.fromisoformat(newest)).total_seconds() / 3600
print("ANTIGO" if age > float(sys.argv[2]) else "OK", newest, len(src), len(after), len(after) - len(before))
PY
)
read -r state newest n_src n_dst n_new <<<"$result"
msg="origem $n_src, notebook $n_dst, novos $n_new, mais recente $newest UTC"
[[ $state == OK ]] || finish 1 FAILED "cópia feita, mas a VPS está sem backup novo há mais de ${MAX_AGE_HOURS}h ($msg)"
finish 0 OK "$msg"
