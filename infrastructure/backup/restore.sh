#!/usr/bin/env bash
# shellcheck source-path=SCRIPTDIR
#
# Restauration d une sauvegarde produite par backup.sh.
#
# Usage :
#   ./infrastructure/backup/restore.sh <archive.tar.gz> --yes
#   ./infrastructure/backup/restore.sh --latest-from-mitv --yes
#
# OPERATION DESTRUCTIVE : ecrase les donnees actuelles (postgres, garage,
# media, Authentik) par celles de l archive. Exige --yes pour s executer.
#
# DEPUIS LE 2026-08-11 UNE RESTAURATION COMPLETE UTILISE DEUX SOURCES : l archive
# (bases + metadonnees) et le depot restic (blobs medias). Ce script gere les deux et
# refuse de se terminer si les medias sont introuvables - voir la section Garage.
# Le fichier de mot de passe restic ne se trouve PAS dans le depot git ni dans les
# secrets GitHub : sans lui le depot est illisible pour toujours. Il doit exister sur
# la machine cible AVANT toute migration (voir infrastructure/MIGRATION.md).
#
# DEPUIS LE 2026-08-14 LE BACKEND OBJET EST GARAGE (ex-MinIO). Les instantanes restic
# pris AVANT cette date contiennent /data/minio (ancien format, incompatible avec la
# stack actuelle qui ne lance plus MinIO) ; ceux pris APRES contiennent /data/garage_data
# et /data/garage_meta. Restaurer un instantane d avant le 14 aout est une operation
# manuelle (voir l historique git de ce fichier et de docker-compose.prod.yml a cette
# date) - ce script ne gere que le format courant.
#
# Pour une migration vers un nouveau serveur :
#   1. Cloner le repo, creer infrastructure/.env (ou laisser la CD le generer).
#   2. Copier le mot de passe restic vers /home/canari/.config/canari/restic-password
#      et le depot (ou le miroir mitv) vers /home/canari/backups/restic-objects.
#   3. Demarrer la stack : docker compose -f infrastructure/docker-compose.prod.yml up -d
#   4. Demarrer Authentik (stack miconnect) si incluse.
#   5. Lancer ce script avec l archive recuperee depuis mitv.
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="$INFRA_DIR/docker-compose.prod.yml"
ENV_FILE="$INFRA_DIR/.env"

# La configuration commune a backup.sh et backup-objects.sh : un chemin qui diverge
# ne casse pas la sauvegarde, il casse la restauration. Commentee dans backup-config.sh.
# Only --latest-from-mitv needs the offsite host: a restore of a LOCAL archive on a rebuilt box (no
# crontab yet) must not stop on a variable it never reads. The branch below refuses an empty one.
: "${BACKUP_SSH_HOST=}"
# shellcheck source=backup-config.sh
. "$SCRIPT_DIR/backup-config.sh"
# shellcheck source=encrypt-offsite.sh
. "$SCRIPT_DIR/encrypt-offsite.sh"
# Par defaut le dernier instantane. Surchargeable pour remonter avant une corruption :
#   RESTIC_SNAPSHOT=<id> ./restore.sh <archive> --yes
RESTIC_SNAPSHOT="${RESTIC_SNAPSHOT:-latest}"

log() { printf '[restore] %s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
fail() { printf '[restore] ERROR %s\n' "$*" >&2; exit 1; }

ARCHIVE=""
CONFIRM="no"
FROM_MITV="no"
for arg in "$@"; do
  case "$arg" in
    --yes) CONFIRM="yes" ;;
    --latest-from-mitv) FROM_MITV="yes" ;;
    -*) fail "option inconnue: $arg" ;;
    *) ARCHIVE="$arg" ;;
  esac
done

[ -f "$ENV_FILE" ] || fail "infrastructure/.env introuvable"
set -a
# The path is a variable and the file holds production secrets: it is never in the tree,
# so there is nothing for shellcheck to follow.
# shellcheck source=/dev/null
. "$ENV_FILE"
set +a
POSTGRES_USER="${POSTGRES_USER:?POSTGRES_USER absent de infrastructure/.env}"

if docker compose version >/dev/null 2>&1; then
  DC=(docker compose -f "$COMPOSE_FILE")
else
  DC=(docker-compose -f "$COMPOSE_FILE")
fi

# Recuperation de la derniere archive depuis mitv si demande.
if [ "$FROM_MITV" = "yes" ]; then
  [ -n "$BACKUP_SSH_HOST" ] || fail "--latest-from-mitv needs BACKUP_SSH_HOST (<user>@<offsite-host>) exported"
  log "Recuperation de la derniere archive depuis ${BACKUP_SSH_HOST}…"
  LATEST="$(ssh -o BatchMode=yes "$BACKUP_SSH_HOST" \
    "ls -1t '$BACKUP_SSH_PATH'/canari-backup-*.tar.gz '$BACKUP_SSH_PATH'/canari-backup-*.tar.gz.gpg 2>/dev/null | sed -n 1p")"
  [ -n "$LATEST" ] || fail "aucune archive sur mitv"
  ARCHIVE="/tmp/$(basename "$LATEST")"
  rsync -az -e "ssh -o BatchMode=yes" "${BACKUP_SSH_HOST}:${LATEST}" "$ARCHIVE"
  log "Archive recuperee: $ARCHIVE"
fi

[ -n "$ARCHIVE" ] || fail "preciser une archive ou --latest-from-mitv"
[ -f "$ARCHIVE" ] || fail "archive introuvable: $ARCHIVE"

if [ "$CONFIRM" != "yes" ]; then
  fail "operation DESTRUCTIVE. Relancer avec --yes pour confirmer la restauration depuis $ARCHIVE"
fi

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/canari-restore.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
# THE OFFSITE COPY IS ENCRYPTED (2026-12-24): decrypt it with the off-host private key first
# (RESTORE_GPG_KEY_FILE, docs/wiki/infrastructure/backup.md "Encrypted offsite copy").
case "$ARCHIVE" in
  *.gpg)
    log "Dechiffrement de l archive offsite…"
    decrypt_offsite "$ARCHIVE" "$STAGE/archive.tar.gz" || fail "dechiffrement impossible, voir ci-dessus"
    ARCHIVE="$STAGE/archive.tar.gz"
    ;;
esac
log "Extraction de l archive…"
tar xzf "$ARCHIVE" -C "$STAGE"
[ -f "$STAGE/MANIFEST.txt" ] && cat "$STAGE/MANIFEST.txt"

# ── PostgreSQL Canari ─────────────────────────────────────────────────────────
# UNE RESTAURATION RESSUSCITE TOUT COMPTE EFFACE APRES L ARCHIVE : la base restauree porte
# un journal d effacements anterieur a eux. Le journal COURANT est donc lu AVANT d ecraser
# la base (core-service, restore-replay.js export), puis rendu au core-service une fois la
# base restauree (replay), qui efface a nouveau chaque compte qu il nomme - sauf le NOUVEAU
# compte d une personne revenue apres son effacement (docs/wiki/account-erasure.md#a-restore-replays-the-erasures).
#  - Un export qui echoue ARRETE la restauration avant toute ecriture.
#  - L entree publique (`frontend`) est arretee de l export au rejeu : un effacement demande
#    dans cette fenetre atterrirait dans la base ecrasee, et dans aucun des deux journaux.
#  - MIGRATION vers un nouveau serveur : le journal courant est celui de l ANCIEN. L y lire
#    (meme commande `export`) et le passer ici par ERASURE_JOURNAL_FROM=<fichier>.
#  - Le fichier reste tant que le rejeu n a pas reussi, et sa presence REFUSE une nouvelle
#    restauration : un second export, lu dans la base deja restauree, l ecraserait par un
#    journal qui ne connait plus ces effacements.
REPLAY_CLI=(exec -T core-service bun dist/account-erasure/restore-replay.js)
ERASURE_JOURNAL="$BACKUP_DIR/erasure-journal-avant-restauration.json"
REPLAY_HINT="${DC[*]} ${REPLAY_CLI[*]} replay < $ERASURE_JOURNAL && rm $ERASURE_JOURNAL && ${DC[*]} start frontend"
if [ -f "$STAGE/postgres_auth_db.sql.gz" ]; then
  [ ! -e "$ERASURE_JOURNAL" ] || fail "un rejeu d effacements est INACHEVE ($ERASURE_JOURNAL).
  Le terminer d abord, rien n a ete restaure cette fois :
    $REPLAY_HINT"
  log "Arret de l entree publique jusqu au rejeu des effacements…"
  "${DC[@]}" stop frontend
  if [ -n "${ERASURE_JOURNAL_FROM:-}" ]; then
    log "Journal d effacements fourni : $ERASURE_JOURNAL_FROM"
    ( umask 077; cp "$ERASURE_JOURNAL_FROM" "$ERASURE_JOURNAL" ) \
      || { "${DC[@]}" start frontend; fail "journal fourni illisible : $ERASURE_JOURNAL_FROM - rien n a ete restaure"; }
  else
    log "Lecture du journal d effacements courant (avant d ecraser la base)…"
    ( umask 077; "${DC[@]}" "${REPLAY_CLI[@]}" export > "$ERASURE_JOURNAL" ) \
      || { rm -f "$ERASURE_JOURNAL"; "${DC[@]}" start frontend
           fail "journal d effacements illisible (core-service demarre ?) - rien n a ete restaure"; }
  fi
  log "Restauration PostgreSQL auth_db…"
  gunzip -c "$STAGE/postgres_auth_db.sql.gz" \
    | "${DC[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d auth_db -v ON_ERROR_STOP=0
  log "Rejeu des effacements que l archive precede…"
  "${DC[@]}" "${REPLAY_CLI[@]}" replay < "$ERASURE_JOURNAL" \
    || fail "rejeu des effacements en echec : des comptes effaces sont REVENUS, et l entree
  publique reste ARRETEE. Le journal est garde ; relancer :
    $REPLAY_HINT"
  # Il nomme des comptes en attente d effacement : il ne survit pas a un rejeu reussi.
  rm -f "$ERASURE_JOURNAL"
  "${DC[@]}" start frontend
fi

# MONGODB : rien a restaurer. Le service a ete supprime le 2026-08-18 et les
# archives anterieures ne portent qu un dump vide (aucune base applicative n a
# jamais existe). Une archive d avant cette date contient encore le membre
# mongo_chat_db.archive.gz ; il est ignore, deliberement.

# ── Garage (volumes objet) ──────────────────────────────────────────────────────
# L ABSENCE N EST JAMAIS SILENCIEUSE : si le depot restic est illisible, ce script S ARRETE
# plutot que d annoncer une restauration complete amputee des medias.
if [ -f "$RESTIC_PASSWORD_FILE" ] && [ -d "$RESTIC_REPO_DIR" ]; then
  log "Restauration des volumes Garage depuis restic ($RESTIC_SNAPSHOT)…"
  "${DC[@]}" stop garage media-service
  # `restic restore --target /` ecrit /data/garage_data et /data/garage_meta, les chemins
  # sous lesquels backup-objects.sh a pris l instantane. Les volumes sont montes a ces
  # emplacements exacts, donc les fichiers atterrissent directement dedans.
  docker run --rm \
    --user "$(id -u):$(id -g)" \
    -v "${CANARI_COMPOSE_PROJECT}_garage_data":/data/garage_data \
    -v "${CANARI_COMPOSE_PROJECT}_garage_meta":/data/garage_meta \
    -v "$RESTIC_REPO_DIR":/repo:ro \
    -v "$RESTIC_PASSWORD_FILE":/pw:ro \
    -e RESTIC_PASSWORD_FILE=/pw \
    -e RESTIC_REPOSITORY=/repo \
    "${RESTIC_IMAGE:-restic/restic:latest}" \
    restore "$RESTIC_SNAPSHOT" --target / --include /data/garage_data --include /data/garage_meta
  "${DC[@]}" start garage media-service
else
  fail "aucune source pour les blobs medias : depot restic illisible
  ($RESTIC_REPO_DIR avec $RESTIC_PASSWORD_FILE).
  Les bases ont peut-etre deja ete restaurees - NE PAS considerer la restauration
  comme terminee. Voir docs/wiki/infrastructure/storage-forecast.md."
fi

# ── Metadonnees media-service (ancien volume media_meta) ─────────────────────
# Les archives d avant le 2026-12-26 portent media_meta.tar.gz : l ancien index JSON, deja importe dans
# auth_db et plus lu par media-service. Il est IGNORE (jamais restaure : il n y a plus de volume), et
# dit. Une archive plus recente n a pas ce membre, ce qui est normal.
if [ -f "$STAGE/media_meta.tar.gz" ]; then
  log "media_meta.tar.gz present dans cette archive : IGNORE (l index des medias est dans auth_db, le volume media_meta n existe plus)"
else
  log "pas de media_meta.tar.gz dans cette archive : normal (l index des medias est dans auth_db)"
fi

# ── Authentik ─────────────────────────────────────────────────────────────────
# UNE ARCHIVE SANS DUMP AUTHENTIK EST UNE ARCHIVE INCOMPLETE, PAS UNE ARCHIVE
# SANS AUTHENTIK. Ce bloc se contentait de ne rien faire, puis la restauration
# annoncait "terminee" : elle rendait le service applicatif a un estate dont
# plus personne ne pouvait ouvrir de session. Les archives d avant le
# 2026-09-24 sont dans ce cas - 93 nuits sans ce membre - et c est au moment de
# restaurer qu il faut le dire, pas apres.
if [ -z "$MICONNECT_PG_CONTAINER" ]; then
  log "Authentik exclu par configuration (MICONNECT_PG_CONTAINER vide)"
elif [ ! -f "$STAGE/authentik_db.sql.gz" ]; then
  fail "archive sans authentik_db.sql.gz : ni les identites ni la configuration OIDC ne seraient restaurees. Prendre une archive posterieure au 2026-09-24, ou relancer avec MICONNECT_PG_CONTAINER= (vide) pour restaurer le reste en connaissance de cause."
elif [ -n "$MICONNECT_SSH_HOST" ]; then
  # LA CLE DE SAUVEGARDE NE SAIT QUE LIRE, DELIBEREMENT. Elle est installee
  # la-bas avec une commande forcee vers authentik-pg-dump : rien de ce qui part
  # d ici ne peut ecrire dans le fournisseur d identite. Ouvrir ce chemin
  # rendrait la restauration automatique, au prix d une cle d ecriture
  # permanente vers Authentik pour un geste qu on fait une fois par decennie.
  # Le choix est discutable, et il est ecrit dans README.md pour pouvoir l etre.
  gunzip -c "$STAGE/authentik_db.sql.gz" > "$STAGE/authentik_db.sql"
  cp "$STAGE/authentik_db.sql" "$BACKUP_DIR/authentik_db-a-restaurer.sql"
  log "Authentik vit sur ${MICONNECT_SSH_HOST}, et cette machine n y a qu un acces"
  log "en LECTURE. Le dump decompresse est ici :"
  log "  ${BACKUP_DIR}/authentik_db-a-restaurer.sql"
  log "Le porter sur la boite Authentik avec un compte administrateur, puis :"
  log "  docker exec -i ${MICONNECT_PG_CONTAINER} psql -U authentik -d authentik -v ON_ERROR_STOP=0 < authentik_db.sql"
  fail "restauration Authentik a terminer a la main (commandes ci-dessus)"
else
  docker inspect "$MICONNECT_PG_CONTAINER" >/dev/null 2>&1 \
    || fail "conteneur Authentik ($MICONNECT_PG_CONTAINER) absent sur cette machine, et MICONNECT_SSH_HOST est vide"
  log "Restauration PostgreSQL Authentik…"
  gunzip -c "$STAGE/authentik_db.sql.gz" \
    | docker exec -i "$MICONNECT_PG_CONTAINER" sh -c \
      'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=0'
fi

log "Restauration terminee. Verifier les services puis redemarrer si besoin :"
log "  ${DC[*]} restart"
