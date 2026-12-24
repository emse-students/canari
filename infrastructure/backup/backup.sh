#!/usr/bin/env bash
# shellcheck source-path=SCRIPTDIR
#
# Sauvegarde complete de toutes les donnees Canari + Authentik.
#
# Produit une archive horodatee unique contenant les dumps logiques coherents
# (PostgreSQL Canari, PostgreSQL Authentik) et les metadonnees media. Conserve
# LOCAL_RETENTION_DAYS jours en local (7) et pousse une copie offsite (rsync)
# gardee BACKUP_RETENTION_DAYS jours (14), CHIFFREE avant de partir (encrypt-offsite.sh).
#
# DEUX RETENTIONS DEPUIS LE 2026-10-24. Le disque local est celui d un hote
# partage, a 92 % ce jour-la, et l archive pesait ~700 Mo par nuit : 15 copies
# locales en coutaient ~10 Go. La copie offsite (meme contenu, verifie identique)
# garde les 14 jours ; le disque partage n en garde que 7.
#
# PERIMETRE : LES BLOBS MEDIAS N EN FONT PLUS PARTIE (bascule du 2026-08-11).
# Ils sont chiffres cote client, donc incompressibles et immuables : les
# re-archiver chaque nuit faisait couter 16 octets a chaque octet vivant sur un
# disque de 125 Go, et le disque se remplissait en 9 a 34 jours a 400 utilisateurs
# quotidiens. Ils sont desormais sauvegardes par backup-objects.sh dans un depot
# restic deduplique (14j / 8 sem / 6 mois + miroir offsite). Le raisonnement et
# les mesures sont dans docs/wiki/infrastructure/storage-forecast.md.
#
# UNE RESTAURATION COMPLETE EXIGE DONC LES DEUX : cette archive pour les bases,
# restore.sh pour les objets. Le manifeste de chaque archive le rappelle.
#
# Concu pour tourner via le timer systemd canari-backup.timer, ou a la main :
#   ./infrastructure/backup/backup.sh
#
# MONGODB N EST PLUS SAUVEGARDE (2026-08-18) parce qu il n existe plus : le
# service etait un vestige, aucune base applicative n a jamais ete creee dedans
# (verifie 2026-08-11 puis 2026-08-18 : seules admin/config/local) et aucun
# service ne s y connectait. Le dump de 116 octets qu il produisait figurait au
# manifeste, ou une ligne vide se lit comme une sauvegarde.
#
# Aucune dependance hote requise hors Docker : pg_dump s execute dans le
# conteneur, le tar des volumes et rclone via des images jetables.
#
set -euo pipefail

# ── Resolution des chemins ────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_DIR="$(cd "$INFRA_DIR/.." && pwd)"
COMPOSE_FILE="$INFRA_DIR/docker-compose.prod.yml"
ENV_FILE="$INFRA_DIR/.env"

# ── Configuration (surchargeable via infrastructure/.env) ──────────────────────
# Commune aux scripts de sauvegarde, et commentee la-bas : backup-config.sh.
# shellcheck source=backup-config.sh
. "$SCRIPT_DIR/backup-config.sh"
# Le dump de auth_db, partage avec le deploiement (sauvegarde juste avant une migration approuvee).
# shellcheck source=dump-auth-db.sh
. "$SCRIPT_DIR/dump-auth-db.sh"
# Offsite : 14 jours, la duree que la politique de confidentialite annonce.
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
# Local : 7 jours, parce que le disque est partage ; jamais plus que l offsite.
LOCAL_RETENTION_DAYS="${LOCAL_RETENTION_DAYS:-7}"

log() { printf '[backup] %s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
fail() { printf '[backup] ERROR %s\n' "$*" >&2; exit 1; }

# shellcheck source=encrypt-offsite.sh
. "$SCRIPT_DIR/encrypt-offsite.sh"

# Charge les variables (POSTGRES_USER, BACKUP_S3_*, …) depuis infrastructure/.env.
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
else
  fail "infrastructure/.env introuvable ($ENV_FILE)"
fi

POSTGRES_USER="${POSTGRES_USER:?POSTGRES_USER absent de infrastructure/.env}"

# Une valeur vide, negative ou non numerique rendrait `-mtime` incoherent ("+-1" efface TOUT, y compris
# l archive de cette nuit) : refuser avant de toucher a quoi que ce soit.
for v in BACKUP_RETENTION_DAYS LOCAL_RETENTION_DAYS; do
  case "${!v}" in ''|*[!0-9]*) fail "$v doit etre un entier >= 0 (recu : '${!v}')" ;; esac
done
[ "$LOCAL_RETENTION_DAYS" -ge 1 ] || fail "LOCAL_RETENTION_DAYS doit valoir au moins 1"

# The key path is mounted into a container: a relative one would silently resolve elsewhere.
if [ -n "$BACKUP_SSH_HOST" ]; then
  case "$BACKUP_GPG_RECIPIENT_FILE" in
    /*) ;;
    *) fail "BACKUP_GPG_RECIPIENT_FILE doit etre un chemin absolu (recu : '${BACKUP_GPG_RECIPIENT_FILE}')" ;;
  esac
fi

if docker compose version >/dev/null 2>&1; then
  DC=(docker compose -f "$COMPOSE_FILE")
elif command -v docker-compose >/dev/null 2>&1; then
  DC=(docker-compose -f "$COMPOSE_FILE")
else
  fail "docker compose introuvable"
fi

TIMESTAMP="$(date '+%Y%m%d-%H%M%S')"
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/canari-backup.XXXXXX")"
ARCHIVE_NAME="canari-backup-${TIMESTAMP}.tar.gz"
ARCHIVE_PATH="${BACKUP_DIR}/${ARCHIVE_NAME}"
ENCRYPTED_PATH="${ARCHIVE_PATH}.gpg"
trap 'rm -rf "$STAGE"; rm -f "$ENCRYPTED_PATH" "$ENCRYPTED_PATH.partial"' EXIT

mkdir -p "$BACKUP_DIR"
log "Demarrage de la sauvegarde -> $ARCHIVE_PATH"

# ── 1. Metadonnees media-service ──────────────────────────────────────────────
# AVANT le dump d auth_db, et c est voulu (2026-12-05) : l index des medias vit dans auth_db, et ce
# volume n en garde que l instantane de repli (media_metadata.json, marque postgresSeq). Pris en
# premier, l instantane n est jamais EN AVANCE sur le dump qui le suit : une restauration de cette
# archive ne remet jamais un fichier qui nomme des lignes que la base restauree n a pas. Les lignes
# ecrites entre les deux sont dans le dump, ce qui est l ordre normal. L ordre inverse est detecte
# au demarrage (WARN, fichier mis de cote, jamais importe), docs/wiki/services/media-service.md.
log "Archivage du volume media_meta…"
docker run --rm \
  -v "${CANARI_COMPOSE_PROJECT}_media_meta":/data:ro \
  -v "$STAGE":/out \
  alpine:latest \
  tar czf /out/media_meta.tar.gz -C /data .

# ── 2. PostgreSQL Canari (auth_db) ────────────────────────────────────────────
# Dump logique coherent via le conteneur (auth socket trust, pas de mot de passe).
log "Dump PostgreSQL auth_db…"
# La recette est dans dump-auth-db.sh, partagee avec le deploiement (sauvegarde juste avant une
# migration approuvee par le proprietaire) ; elle verifie aussi le flux avec gzip -t.
dump_auth_db "$STAGE/postgres_auth_db.sql.gz" "${DC[@]}" ||
  fail "dump PostgreSQL auth_db impossible ou tronque"

# ── 3. Authentik (stack miconnect) ────────────────────────────────────────────
# DEPUIS LE 2026-06-22 CETTE STACK N EST PLUS SUR CETTE MACHINE : elle a sa
# propre VM. Le "docker inspect" local qui la cherchait ici a donc echoue chaque
# nuit pendant 93 nuits, et la branche qui rattrapait cet echec ecrivait un
# avertissement puis continuait - l archive repartait sans les identites ni la
# configuration OIDC, et le manifeste continuait de les annoncer.
#
# UNE SOURCE CONFIGUREE ET INJOIGNABLE EST UNE PANNE, PAS UNE EXCLUSION. Les
# deux cas etaient confondus dans une seule condition ; ils sont separes ici, et
# seule la variable VIDE - le seul geste par lequel quelqu un declare ne pas
# vouloir cette source - autorise a continuer sans elle.
if [ -z "$MICONNECT_PG_CONTAINER" ]; then
  log "Authentik exclu par configuration (MICONNECT_PG_CONTAINER vide)"
elif [ -n "$MICONNECT_SSH_HOST" ]; then
  log "Dump PostgreSQL Authentik via ${MICONNECT_SSH_HOST}…"
  # La cle de "canari" est installee la-bas avec une commande forcee vers
  # authentik-pg-dump (cf authentik-pg-dump.sh) : l argument ci-dessous est donc
  # ignore par le serveur, et il est ecrit quand meme parce qu il dit ce qui va
  # tourner a quelqu un qui lit ce fichier.
  ssh -o BatchMode=yes -o ConnectTimeout=10 "$MICONNECT_SSH_HOST" authentik-pg-dump \
    > "$STAGE/authentik_db.sql.gz" \
    || fail "dump Authentik impossible via ${MICONNECT_SSH_HOST} (cle, reseau ou conteneur)"
else
  docker inspect "$MICONNECT_PG_CONTAINER" >/dev/null 2>&1 \
    || fail "conteneur Authentik ($MICONNECT_PG_CONTAINER) absent sur cette machine, et MICONNECT_SSH_HOST est vide"
  log "Dump PostgreSQL Authentik (conteneur local)…"
  docker exec "$MICONNECT_PG_CONTAINER" sh -c \
    'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' \
    | gzip > "$STAGE/authentik_db.sql.gz"
fi

# Un flux tronque produit un fichier qui a l air d un dump et ne se decompresse
# pas. C est exactement ce qu une restauration decouvre trop tard.
if [ -f "$STAGE/authentik_db.sql.gz" ]; then
  gzip -t "$STAGE/authentik_db.sql.gz" \
    || fail "dump Authentik illisible (flux tronque)"
fi

# ── 4. Manifeste + archive unique ─────────────────────────────────────────────
# LE MANIFESTE EST DERIVE DE CE QUI A ETE PRODUIT, JAMAIS ECRIT A L AVANCE.
# Il etait un texte constant qui annoncait trois membres : quand l un d eux a
# cesse d etre produit, l archive a continue de le promettre pendant 93 jours.
# Un manifeste qui peut mentir est pire qu un membre manquant, parce qu il est
# precisement ce qu on lit pour savoir si le membre est la - la meme lecon que
# le dump MongoDB de 116 octets ci-dessous, qui n avait pas suffi.
describe_member() {
  case "$1" in
    postgres_auth_db.sql.gz)
      printf 'Canari: users, channels, posts, forms, paiements, ET l historique MLS chiffre (queued_message, mls_*)' ;;
    media_meta.tar.gz)
      printf 'Canari: metadonnees media-service' ;;
    authentik_db.sql.gz)
      printf 'Authentik: identites, config OIDC' ;;
    *)
      printf 'membre non decrit - ajouter sa description a describe_member() dans backup.sh' ;;
  esac
}

MEMBERS=""
for member in "$STAGE"/*; do
  name="$(basename "$member")"
  MEMBERS="${MEMBERS}  - ${name}  ($(du -h "$member" | cut -f1), $(describe_member "$name"))
"
done

cat > "$STAGE/MANIFEST.txt" <<EOF
Canari backup
timestamp: $TIMESTAMP
created_by: $(whoami)@$(hostname)
git_commit: $(git -C "$REPO_DIR" rev-parse --short HEAD 2>/dev/null || echo "n/a")
contenu (liste etablie a partir des fichiers reellement archives) :
${MEMBERS}
NOTE - MongoDB ne figure plus ici (2026-08-18) : le service a ete supprime de la
stack. Il ne contenait aucune base applicative et aucun service ne s y
connectait. Cette ligne du manifeste annoncait "blobs MLS chiffres / historique",
ce qui etait faux - cet historique est dans PostgreSQL, et l est toujours.

ATTENTION - les blobs medias (volumes Garage, ex-MinIO) NE SONT PLUS DANS CETTE ARCHIVE.
Ils sont sauvegardes par backup-objects.sh dans le depot restic
${BACKUP_DIR}/restic-objects (14j / 8 sem / 6 mois, miroir offsite au meme endroit).
Une restauration complete = cette archive + restore.sh pour les objets.
EOF

log "Creation de l archive finale…"
tar czf "$ARCHIVE_PATH" -C "$STAGE" .
ARCHIVE_SIZE="$(du -h "$ARCHIVE_PATH" | cut -f1)"
log "Archive locale ecrite ($ARCHIVE_SIZE)"

# ── 5. Retention locale ───────────────────────────────────────────────────────
log "Purge des sauvegardes locales > ${LOCAL_RETENTION_DAYS} jours…"
find "$BACKUP_DIR" -maxdepth 1 -name 'canari-backup-*.tar.gz' -type f \
  -mtime "+${LOCAL_RETENTION_DAYS}" -print -delete || true
# A killed run leaves its half-written encrypted copy behind (the trap does not run on SIGKILL).
find "$BACKUP_DIR" -maxdepth 1 -name 'canari-backup-*.tar.gz.gpg.partial' -type f \
  -mmin +1440 -print -delete || true

# ── 6. Copie offsite via SSH/rsync (serveur LAN offsite) ─────────────────────────
# CHIFFREE AVANT DE PARTIR (proprietaire, 2026-12-24), avec une cle PUBLIQUE : l hote chiffre et ne
# sait pas dechiffrer, la cle privee est hors de l hote. Jamais de repli en clair : sans cle publique
# valable (encrypt-offsite.sh), la copie offsite est REFUSEE et la sauvegarde echoue (la copie locale,
# elle, est deja ecrite et reste en clair, c est la restauration rapide).
if [ -n "$BACKUP_SSH_HOST" ]; then
  log "Chiffrement de l archive pour l offsite (cle publique ${BACKUP_GPG_RECIPIENT_FILE})…"
  encrypt_for_offsite "$ARCHIVE_PATH" "$ENCRYPTED_PATH.partial" ||
    fail "copie offsite REFUSEE: chiffrement impossible (jamais de copie en clair, voir encrypt-offsite.sh)"
  mv "$ENCRYPTED_PATH.partial" "$ENCRYPTED_PATH"
  log "Envoi offsite vers ${BACKUP_SSH_HOST}:${BACKUP_SSH_PATH}…"
  ssh -o BatchMode=yes -o ConnectTimeout=10 "$BACKUP_SSH_HOST" "mkdir -p '$BACKUP_SSH_PATH'"
  rsync -az --partial -e "ssh -o BatchMode=yes -o ConnectTimeout=10" \
    "$ENCRYPTED_PATH" "${BACKUP_SSH_HOST}:${BACKUP_SSH_PATH}/" ||
    fail "rsync offsite echoue (copie non envoyee, purge offsite sautee)"
  log "Copie offsite reussie (${ARCHIVE_NAME}.gpg)"
  rm -f "$ENCRYPTED_PATH"

  # Retention offsite : BACKUP_RETENTION_DAYS, distincte de la locale (en-tete). Les deux noms :
  # `.tar.gz.gpg` (depuis 2026-12-24) et `.tar.gz` (les copies en clair d avant, qui vieillissent).
  log "Purge des sauvegardes offsite > ${BACKUP_RETENTION_DAYS} jours…"
  ssh -o BatchMode=yes -o ConnectTimeout=10 "$BACKUP_SSH_HOST" \
    "find '$BACKUP_SSH_PATH' -maxdepth 1 \\( -name 'canari-backup-*.tar.gz' -o -name 'canari-backup-*.tar.gz.gpg' \\) -type f -mtime +${BACKUP_RETENTION_DAYS} -delete" \
    || log "WARN purge offsite incomplete"
else
  log "WARN offsite non configure (BACKUP_SSH_HOST vide) - sauvegarde locale seule"
fi

log "Sauvegarde terminee: $ARCHIVE_PATH"
