#!/usr/bin/env bash
# Restores the latest backup into a throwaway, network-isolated PostgreSQL
# container and a temporary directory, validates it and removes everything.
# Never touches the production database, volumes or files.
# Usage: omni-backup-restore-test [repository]   (default: local repository)
set -Eeuo pipefail
umask 077

CONFIG=${OMNI_BACKUP_CONFIG:-/etc/omni-backup/backup.env}
# shellcheck disable=SC1090
source "$CONFIG"
: "${LOCAL_REPOSITORY:=/var/backups/omni/restic}"
: "${UPLOADS_VOLUME:=omni-production_uploads}"
: "${STATE_DIR:=/var/lib/omni-backup}"
export RESTIC_PASSWORD_FILE=${RESTIC_PASSWORD_FILE:-/etc/omni-backup/restic-password}
export RESTIC_CACHE_DIR=${RESTIC_CACHE_DIR:-/var/cache/omni-backup/restic}
REPO=${1:-$LOCAL_REPOSITORY}
mkdir -p "$STATE_DIR"

exec 9>/run/omni-backup.lock
flock -n 9 || { echo "ERRO: backup em execução; tente depois" >&2; exit 3; }

WORK=$(mktemp -d /var/tmp/omni-restore-test.XXXXXX)
NAME=omni-restore-test-$(basename "$WORK" | cut -d. -f2 | tr 'A-Z' 'a-z')
REPORT=$STATE_DIR/restore-test.log
cleanup() {
  local code=$?
  (( code == 0 )) || log "RESULTADO: FALHOU (código $code)"
  # Only the container created by this run (ID written by docker run); -v also
  # removes its anonymous data volume. Named volumes are never removed by -v.
  if [[ -s $WORK/cid ]] && ! docker rm -fv "$(<"$WORK/cid")" >/dev/null; then
    log "ERRO: contêiner de teste não removido: $NAME"
    (( code )) || code=1
  fi
  rm -rf -- "$WORK"
  [[ -f $REPORT.tmp ]] && mv "$REPORT.tmp" "$REPORT"
  return "$code"
}
trap cleanup EXIT
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$REPORT.tmp"; }
: >"$REPORT.tmp"

log "Teste de restauração isolado; repositório: $REPO"
restic -r "$REPO" restore latest --tag db --target "$WORK/db" --quiet
restic -r "$REPO" restore latest --tag uploads --target "$WORK/uploads" --quiet
SNAP=$(restic -r "$REPO" snapshots latest --tag db --compact | awk 'NR==3 {print $1, $2, $3}')
log "Snapshot do banco: $SNAP"

# Isolated container: no network, random credentials, removed at the end.
docker run -d --cidfile "$WORK/cid" --name "$NAME" --network none \
  -e POSTGRES_USER=restore_test -e POSTGRES_DB=restore_test \
  -e POSTGRES_PASSWORD="$(head -c 24 /dev/urandom | base64 | tr -dc A-Za-z0-9)" \
  -v "$WORK/db:/restore:ro" postgres:17-alpine >/dev/null
for _ in $(seq 60); do docker exec "$NAME" pg_isready -h 127.0.0.1 -U restore_test -d restore_test >/dev/null 2>&1 && break; sleep 1; done
docker exec "$NAME" pg_isready -h 127.0.0.1 -U restore_test -d restore_test >/dev/null
sleep 2
docker exec "$NAME" pg_restore -U restore_test -d restore_test --no-owner --no-privileges --exit-on-error /restore/omni-db.dump
q() { docker exec "$NAME" psql -U restore_test -d restore_test -XAtc "$1"; }
TABLES=$(q "select count(*) from information_schema.tables where table_schema='public'")
MIGRATION=$(q "select name from migrations order by id desc limit 1")
log "PostgreSQL restaurado iniciou; tabelas públicas: $TABLES; última migration: $MIGRATION"
for t in companies users products orders order_items inventory_movements; do
  log "  contagem $t: $(q "select count(*) from $t")"
done

SRC=$(find "$WORK/uploads" -type d -name _data | head -1)
[[ -n $SRC ]] || { log "ERRO: uploads não encontrados no snapshot"; exit 1; }
RESTORED=$(find "$SRC" -type f | wc -l)
UNREADABLE=$(find "$SRC" -type f ! -readable | wc -l)
LIVE=$(docker volume inspect -f '{{.Mountpoint}}' "$UPLOADS_VOLUME")
DIFF=$(diff <(cd "$SRC" && find . -type f -exec sha256sum {} + | sort -k2) \
            <(cd "$LIVE" && find . -type f -exec sha256sum {} + | sort -k2) | grep -c '^[<>]' || true)
log "Uploads restaurados: $RESTORED arquivos; ilegíveis: $UNREADABLE; diferenças de checksum vs. volume atual: $DIFF"
(( TABLES > 0 && UNREADABLE == 0 )) || exit 1
log "RESULTADO: OK (ambiente temporário removido em seguida)"
