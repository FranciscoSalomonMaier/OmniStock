#!/usr/bin/env bash
# Omni daily backup: PostgreSQL (pg_dump -Fc), uploads volume and .env.production
# into encrypted restic repositories (local + optional off-site).
# Installed as /usr/local/sbin/omni-backup. Configuration: /etc/omni-backup/backup.env
# Never prints secrets. Retention runs only after a verified, successful backup.
set -Eeuo pipefail
umask 077

usage() { echo "uso: omni-backup [--no-retention | --check-permissions]" >&2; exit 2; }
MODE=backup RETENTION=1
(( $# <= 1 )) || usage
case ${1:-} in
  "") ;;
  --no-retention) RETENTION=0 ;;
  --check-permissions) MODE=check ;;
  *) usage ;;
esac

CONFIG=${OMNI_BACKUP_CONFIG:-/etc/omni-backup/backup.env}
[[ -r $CONFIG ]] || { echo "ERRO: configuração ausente: $CONFIG" >&2; exit 2; }
# shellcheck disable=SC1090
source "$CONFIG"

: "${OMNI_DIR:=/opt/omni}"
: "${UPLOADS_VOLUME:=omni-production_uploads}"
: "${LOCAL_REPOSITORY:=/var/backups/omni/restic}"
: "${STAGING_DIR:=/var/backups/omni/staging}"
: "${STATE_DIR:=/var/lib/omni-backup}"
: "${MIN_FREE_MB:=2048}"
: "${KEEP_DAILY:=7}" "${KEEP_WEEKLY:=4}" "${KEEP_MONTHLY:=6}"
: "${OFFSITE_REPOSITORY:=}"
: "${READ_GROUP:=omni-backup-read}"
export RESTIC_PASSWORD_FILE=${RESTIC_PASSWORD_FILE:-/etc/omni-backup/restic-password}
export RESTIC_CACHE_DIR=${RESTIC_CACHE_DIR:-/var/cache/omni-backup/restic}

log() { echo "$(date -u +%FT%TZ) $*"; }

# Exact read pattern for the restricted SFTP account (group READ_GROUP):
#   parent dir root:<group> 0710 | dirs root:<group> 2750 | files root:<group> 0440
#   any other file type is rejected. Returns 1 on any deviation.
# Missing group: with --require-group (explicit check) it is an error; without it
# (normal backup) the check is skipped, so backups keep working if the pull access is removed.
check_read_permissions() {
  local repo=$1 require=${2:-} parent bad
  if ! getent group "$READ_GROUP" >/dev/null; then
    if [[ $require == --require-group ]]; then
      log "ERRO: grupo $READ_GROUP não existe; nada a verificar"; return 1
    fi
    log "Checagem de permissões ignorada: grupo $READ_GROUP não existe"; return 0
  fi
  parent=$(stat -c '%a %U:%G' "$(dirname "$repo")")
  if [[ $parent != "710 root:$READ_GROUP" ]]; then
    log "ERRO: pasta pai fora do padrão (esperado 710 root:$READ_GROUP, encontrado $parent)"; return 1
  fi
  bad=$(find "$repo" \( \
          \( ! -type d ! -type f \) -o ! -user root -o ! -group "$READ_GROUP" \
          -o \( -type d ! -perm 2750 \) -o \( -type f ! -perm 0440 \) \
        \) -printf '%y %m %u:%g %P\n' -quit)
  if [[ -n $bad ]]; then
    log "ERRO: permissão fora do padrão no repositório (tipo modo dono:grupo caminho): $bad"; return 1
  fi
  return 0
}

if [[ $MODE == check ]]; then
  # Read-only: no lock, no status file, no snapshot. A failure exits with code 1 (set -e).
  check_read_permissions "$LOCAL_REPOSITORY" --require-group
  log "Permissões OK: $LOCAL_REPOSITORY"
  exit 0
fi

mkdir -p "$STATE_DIR" "$STAGING_DIR" "$RESTIC_CACHE_DIR"
STATUS_FILE=$STATE_DIR/status
status() { printf '%s %s %s\n' "$(date -u +%FT%TZ)" "$1" "$2" >"$STATUS_FILE.tmp" && mv "$STATUS_FILE.tmp" "$STATUS_FILE"; }

exec 9>/run/omni-backup.lock
flock -n 9 || { log "ERRO: outro backup já está em execução"; exit 3; }

DUMP=""
on_error() {
  local code=$?
  status FAILED "linha $1 (código $code); veja: journalctl -u omni-backup"
  log "FALHA: backup interrompido na linha $1 (código $code)"
  [[ -n $DUMP ]] && rm -f -- "$DUMP"
  exit "$code"
}
trap 'on_error $LINENO' ERR

[[ -r $RESTIC_PASSWORD_FILE ]] || { log "ERRO: senha do restic ausente: $RESTIC_PASSWORD_FILE"; false; }

free_mb() { df -Pm "$1" | awk 'NR==2 {print $4}'; }
FREE=$(free_mb "$STAGING_DIR")
if (( FREE < MIN_FREE_MB )); then
  log "ERRO: espaço livre insuficiente em $STAGING_DIR: ${FREE} MB (mínimo ${MIN_FREE_MB} MB)"
  false
fi

compose() { "$OMNI_DIR/deploy/compose.sh" "$@"; }
UPLOADS_DIR=$(docker volume inspect -f '{{.Mountpoint}}' "$UPLOADS_VOLUME")
[[ -d $UPLOADS_DIR ]] || { log "ERRO: volume de uploads não encontrado: $UPLOADS_VOLUME"; false; }

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
DUMP=$STAGING_DIR/omni-db-$STAMP.dump

log "Gerando dump lógico do PostgreSQL (pg_dump -Fc)"
compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' >"$DUMP"
[[ -s $DUMP ]] || { log "ERRO: dump vazio"; false; }
ENTRIES=$(compose exec -T postgres pg_restore --list <"$DUMP" | grep -c ' TABLE DATA ' || true)
(( ENTRIES > 0 )) || { log "ERRO: pg_restore --list não encontrou dados de tabelas no dump"; false; }
DUMP_SIZE=$(du -h "$DUMP" | cut -f1)
log "Dump válido: $DUMP_SIZE, $ENTRIES tabelas com dados (pg_restore --list)"
UPLOAD_FILES=$(find "$UPLOADS_DIR" -type f | wc -l)
log "Uploads: $UPLOAD_FILES arquivos em $UPLOADS_VOLUME"

ensure_repo() { restic -r "$1" cat config >/dev/null 2>&1 || { log "Inicializando repositório restic: $2"; restic -r "$1" init >/dev/null; }; }

backup_to() {
  local repo=$1 label=$2
  ensure_repo "$repo" "$label"
  log "[$label] Enviando banco"
  restic -r "$repo" backup --quiet --host omni-production --tag omni --tag db \
    --stdin --stdin-filename omni-db.dump <"$DUMP"
  log "[$label] Enviando uploads"
  restic -r "$repo" backup --quiet --host omni-production --tag omni --tag uploads "$UPLOADS_DIR"
  log "[$label] Enviando configuração (.env.production)"
  restic -r "$repo" backup --quiet --host omni-production --tag omni --tag config "$OMNI_DIR/.env.production"
  log "[$label] Verificando repositório (restic check)"
  restic -r "$repo" check --quiet
  if (( RETENTION )); then
    log "[$label] Aplicando retenção: $KEEP_DAILY diários, $KEEP_WEEKLY semanais, $KEEP_MONTHLY mensais"
    restic -r "$repo" forget --quiet --prune --group-by host,tags \
      --keep-daily "$KEEP_DAILY" --keep-weekly "$KEEP_WEEKLY" --keep-monthly "$KEEP_MONTHLY"
  else
    log "[$label] Retenção NÃO aplicada (--no-retention)"
  fi
  log "[$label] OK: $(restic -r "$repo" snapshots --tag db --json | grep -o '"short_id"' | wc -l) snapshots de banco retidos"
}

backup_to "$LOCAL_REPOSITORY" local
check_read_permissions "$LOCAL_REPOSITORY"
if [[ -n $OFFSITE_REPOSITORY ]]; then
  backup_to "$OFFSITE_REPOSITORY" externo
  RESULT=OK
  DETAIL="local e externo; banco $DUMP_SIZE; $UPLOAD_FILES uploads"
else
  RESULT=OK_LOCAL_ONLY
  DETAIL="ATENÇÃO: sem cópia externa configurada (OFFSITE_REPOSITORY); banco $DUMP_SIZE; $UPLOAD_FILES uploads"
  log "ATENÇÃO: nenhuma cópia externa configurada; o backup existe apenas nesta VPS"
fi

(( RETENTION )) || DETAIL="$DETAIL; sem retenção (--no-retention)"
rm -f -- "$DUMP"
DUMP=""
FREE=$(free_mb "$STAGING_DIR")
(( FREE < MIN_FREE_MB )) && log "ATENÇÃO: espaço livre baixo após o backup: ${FREE} MB"
status "$RESULT" "$DETAIL"
log "Concluído: $RESULT"
