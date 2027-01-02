# Sauvegarde et restauration Canari

Sauvegarde complete de toutes les donnees persistantes, avec une copie locale
(restauration rapide) et une copie offsite sur un serveur LAN
(protection contre la perte du serveur de production).

## Ce qui est sauvegarde

| Source | Methode | Contenu |
| --- | --- | --- |
| PostgreSQL Canari (`auth_db`) | `pg_dump` (dump logique coherent) | users, channels, posts, forms, paiements, **et l historique MLS chiffre** (`queued_message`, `mls_*`) |
| Garage (`${CANARI_COMPOSE_PROJECT}_garage_data`, `${CANARI_COMPOSE_PROJECT}_garage_meta`) | **depot restic deduplique uniquement** (voir plus bas) | medias chiffres |
| media-service (index des medias) | dans `auth_db` (dump ci-dessus) ; le volume `media_meta` n est plus sauvegarde (2026-12-26) | metadonnees media |
| PostgreSQL Authentik (`miconnect`, **sur une autre VM**) | `pg_dump` par SSH a commande forcee | identites, config OIDC |

Non sauvegarde car transitoire : Redis.

Jamais sauvegarde, par decision (D2, 2026-11-09) : `${CANARI_COMPOSE_PROJECT}_garage_live_meta` et
`_garage_live_data` (le noeud `garage-live`), les segments des directs et leurs rediffusions (gardees 3 jours). `backup-objects.sh` monte une liste
fermee de volumes qui ne le nomme pas, et `.github/scripts/tests/backup-sources.test.sh` echoue s il
le montait ([live-replays](../../docs/wiki/live-replays.md)).

Chaque execution produit une archive unique `canari-backup-AAAAMMJJ-HHMMSS.tar.gz`.

> **MongoDB a ete SUPPRIME de la stack le 2026-08-18**, et son dump avec. L instance ne
> contenait aucune base applicative (verifie le 2026-08-11 puis le 2026-08-18 : seules
> `admin`, `config` et `local` existent) et aucun service ne s y connectait - il n a jamais
> existe de chaine de connexion MongoDB dans le code. Ce tableau annoncait que Mongo portait
> les "blobs MLS chiffres / historique", ce qui etait faux : cet historique est dans
> PostgreSQL. Une archive de 116 octets au manifeste n est pas une panne, mais elle se lit
> comme une sauvegarde, et c est pire. Les archives anterieures au 2026-08-18 portent encore
> le membre `mongo_chat_db.archive.gz` ; `restore.sh` l ignore deliberement.

## Une restauration complete utilise DEUX sources

Depuis la bascule du 2026-08-11, l archive ne contient plus les blobs medias. Il faut
donc l archive (bases + metadonnees) **et** le depot restic (medias). `restore.sh` gere
les deux automatiquement et **s arrete** si les medias sont introuvables, plutot que de
terminer en annoncant une restauration complete qui aurait saute 87 % des donnees.

## Stockage et retention

- Local : `/home/canari/backups`, retention `LOCAL_RETENTION_DAYS` jours (7 par defaut).
- Offsite : `<utilisateur-backup>@<hote-offsite>:<dossier-offsite>`, retention
  `BACKUP_RETENTION_DAYS` jours (14 par defaut). Separees le 2026-10-24 : le disque local est
  partage ([backup](../../docs/wiki/infrastructure/backup.md#retention)).

**La copie offsite est chiffree avant de partir** (2026-12-24) : `encrypt-offsite.sh` la chiffre avec
une cle PUBLIQUE gpg (`BACKUP_GPG_RECIPIENT_FILE`, `~/.config/canari/backup-recipient.pub`), dans
notre propre image (`Dockerfile.gpg`), rien n est installe sur l hote. La cle privee est gardee hors
de l hote ; sans cle publique valable la copie est REFUSEE et la sauvegarde echoue, jamais de copie en
clair. Le fichier offsite est `canari-backup-<date>.tar.gz.gpg` ; la copie locale reste en clair.
Test de restauration nocturne : `restore-test.sh` restaure la derniere archive dans une base jetable (sans reseau, ni volume) et compare les lignes de chaque table au dump ; le rapport quotidien lit son verdict (docs/wiki/infrastructure/backup.md). Il est planifie par le job `backups` de `scheduled.yml` (`run-restore-test.sh`), pas par la crontab.

Restauration : `RESTORE_GPG_KEY_FILE=<cle privee> ./restore.sh --latest-from-mitv --yes`
([backup](../../docs/wiki/infrastructure/backup.md#encrypted-offsite-copy-2026-12-24)).

L acces offsite utilise la cle SSH de `canari` (`~/.ssh/id_ed25519`), autorisee
pour l utilisateur dedie, non privilegie, du serveur offsite.

## Installation (serveur de production)

Planification active : **crontab de l utilisateur `canari`** (ne necessite pas
root), declenchee chaque jour a 03:30 :

```cron
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# Obligatoire : sans valeur par defaut dans le depot. Vide = pas de copie offsite.
BACKUP_SSH_HOST=<utilisateur-backup>@<hote-offsite>
30 3 * * * cd /home/canari/canari && ./infrastructure/backup/backup.sh >> /home/canari/backups/backup.log 2>&1
```

Verifier : `crontab -l` et `tail -f /home/canari/backups/backup.log`.

Alternative si un acces root est disponible (timer systemd, fournis dans ce
dossier) :

```bash
sudo cp infrastructure/backup/canari-backup.service /etc/systemd/system/
sudo cp infrastructure/backup/canari-backup.timer   /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now canari-backup.timer
systemctl list-timers canari-backup.timer
```

Lancer une sauvegarde immediate :

```bash
sudo systemctl start canari-backup.service
journalctl -u canari-backup.service -f
# ou directement :
./infrastructure/backup/backup.sh
```

## Configuration (optionnelle, via `infrastructure/.env`)

| Variable | Defaut | Role |
| --- | --- | --- |
| `BACKUP_DIR` | `/home/canari/backups` | dossier local des archives |
| `BACKUP_RETENTION_DAYS` | `14` | retention offsite |
| `LOCAL_RETENTION_DAYS` | `7` | retention locale |
| `BACKUP_SSH_HOST` | aucune (obligatoire) | cible offsite `<utilisateur-backup>@<hote-offsite>` ; vide = desactive ; absente = la sauvegarde s'arrete |
| `BACKUP_SSH_PATH` | `<dossier-offsite>` | dossier offsite |
| `MICONNECT_PG_CONTAINER` | `miconnect-postgresql-1` | conteneur PG Authentik (vide = exclu) |
| `MICONNECT_SSH_HOST` | vide | machine qui porte Authentik (vide = conteneur local, le cas depuis le 2026-09-24) |
| `CANARI_COMPOSE_PROJECT` | `canari-prod` | nom du projet compose (`docker-compose.prod.yml`'s `name:`) - les volumes ci-dessus sont montes par un `docker run` brut, en dehors de `docker compose`, donc rien ne le resout depuis le fichier |

> `authentik-target` est un **alias** `~/.ssh/config` de la boite applicative, et non
> un `user@hote` : c est lui qui porte la cle dediee et `IdentitiesOnly`. La valeur
> est aussi dans `.env.example`, sans quoi le prochain deploiement l effacerait.

## Authentik vit ailleurs, et la sauvegarde l a ignore 94 nuits

**Du 2026-06-23 au 2026-09-24, aucune archive n a contenu `authentik_db.sql.gz`** -
94 nuits d affilee, et l archive du 2026-09-23 est celle ou on l a vu. **Le
correctif ci-dessous a ete ecrit le 2026-09-23 et n a rien change pendant une nuit
de plus**, pour la raison qu une section entiere plus bas documente : il est reste
dans le depot. La premiere archive a contenir Authentik est celle du 2026-09-24
a 13:02, ecrite a la main. Ce n etait
pas une panne bruyante : la stack Authentik a demenage sur sa propre VM le
2026-06-22, le `docker inspect` local qui la cherchait ici a cesse de la trouver,
et la branche de rattrapage ecrivait `WARN conteneur Authentik absent - ignore`
avant de continuer. La sauvegarde se terminait par `Sauvegarde terminee` et
sortait en 0.

**Trois defauts distincts, et le troisieme est le plus grave.**

1. **Une source configuree et injoignable etait traitee comme une exclusion.**
   Une seule condition portait les deux cas. Ils sont separes : seule une valeur
   VIDE - le seul geste par lequel quelqu un declare ne pas vouloir cette source
   - autorise a continuer sans elle. Une valeur posee et injoignable fait
   desormais **echouer** la sauvegarde.
2. **La sauvegarde ne savait pas atteindre la nouvelle machine.** Elle le sait :
   `MICONNECT_SSH_HOST` - **et elle ne l a su sur la BOITE que le 2026-09-24**,
   parce que savoir dans le depot n est pas savoir sur la machine.
3. **LE MANIFESTE, LUI, CONTINUAIT D ANNONCER LE MEMBRE.** C etait un texte
   constant. Pendant 94 nuits, chaque archive a promis des identites qu elle ne
   contenait pas - et le manifeste est precisement ce qu on lit pour savoir si
   elles sont la. Il est maintenant **derive des fichiers reellement produits**.
   Le meme fichier portait deja la lecon du dump MongoDB de 116 octets ; elle n
   avait pas suffi parce qu elle etait ecrite comme une anecdote et non comme une
   contrainte.

`restore.sh` avait le symetrique : une archive sans ce membre le faisait ne rien
faire, puis annoncer `Restauration terminee`. Il **refuse** maintenant.

### La cle de la boite applicative ne sait que LIRE

Le compte qui possede la stack Authentik est membre de `sudo` et de `docker`,
donc equivalent root sur cette machine. Y autoriser la cle de `canari` sans plus
donnerait a la boite applicative les pleins pouvoirs sur le fournisseur d
identite - et la direction interessante est l inverse.

La cle est donc installee avec une **commande forcee** :

```
command="/home/<compte>/bin/authentik-pg-dump",restrict ssh-ed25519 AAAA… canari@canari
```

`authentik-pg-dump.sh` de ce dossier est ce programme, et c est la liste
exhaustive de ce que la cle peut faire. **Mesure le 2026-09-24** : la meme cle a
qui l on demande `id; cat /etc/shadow` renvoie le dump PostgreSQL, parce que le
serveur ignore la commande du client. `restrict` refuse en plus pty, agent, X11
et port forwarding.

Installation sur la machine qui porte Authentik (aucun droit root necessaire) :

```bash
scp infrastructure/backup/authentik-pg-dump.sh <hote>:bin/authentik-pg-dump
ssh <hote> 'chmod 0755 ~/bin/authentik-pg-dump'
# puis ajouter la ligne ci-dessus a ~/.ssh/authorized_keys
```

> **`<hote>` et `<compte>` ne sont pas nommes ici volontairement.** Depuis le
> 2026-09-24 cette machine est l hote mutualise de la DSI, et le compte qui y porte
> la stack est nominatif : nommer l un ou l autre dans un depot PUBLIC, c est
> publier une carte d acces sur une machine qui ne nous appartient pas.

**La restauration n est deliberement PAS automatique.** L ouvrir demanderait une
cle d **ecriture** permanente de la boite applicative vers le fournisseur d
identite, pour un geste qu on fait une fois par decennie. `restore.sh`
decompresse donc le dump, dit ou il est, donne la commande a jouer sur la boite
Authentik, et echoue plutot que d annoncer une restauration complete. Le choix
est discutable : il est ecrit ici pour pouvoir l etre.

## Sauvegarde dedupliquee des volumes objets (`backup-objects.sh`)

`backup.sh` re-archivait le volume objet (MinIO, a l epoque) **en entier chaque nuit** et en
gardait 14 : chaque octet vivant coutait donc 15 octets de disque. Les blobs medias sont
chiffres cote client, donc incompressibles et immuables - c est exactement le cas ou une
sauvegarde dedupliquee change tout. Le modele chiffre est dans
[storage-forecast](../../docs/wiki/infrastructure/storage-forecast.md).

`backup-objects.sh` sauvegarde `${CANARI_COMPOSE_PROJECT}_garage_data`,
et `${CANARI_COMPOSE_PROJECT}_garage_meta` dans un depot
**restic** (image jetable, aucune dependance hote),
applique une retention 14 jours / 8 semaines / 6 mois, verifie l integrite du depot, puis
miroite le depot sur le serveur offsite. Planifie a **04:00**, apres le tar.

**L etape `backup` lit en root, et elle seule** (2026-09-30) : Garage ecrit
`garage_meta/node_key` en `root:root 0600`, aucun instantane ne l avait jamais contenu, et
l echec de lecture arretait le script avant son miroir offsite. Le depot est rendu au compte
juste apres. La configuration commune aux quatre scripts est `backup-config.sh`.

**Ce qui le signale : `backup-report.sh`**, chaque matin via le job `backups` de
`scheduled.yml` - l archive et l instantane de la nuit, entiers et hors site, lus sur les
artefacts et jamais sur un code de sortie. Le detail est dans le
[wiki](../../docs/wiki/infrastructure/backup.md#what-reports-it-backup-reportsh).

**Le backend objet a migre de MinIO vers Garage le 2026-08-14** (MinIO n est plus maintenu en
amont) - voir [docker](../../docs/wiki/infrastructure/docker.md). Le depot restic continue le
meme historique de sauvegarde ; seuls les chemins montes ont change (`/data/minio` ->
`/data/garage_data` + `/data/garage_meta`). Les instantanes pris avant cette date restent dans
l ancien format - voir le commentaire en tete de `restore.sh`.

Mesures du 2026-08-11 sur la production :

| Mesure | Valeur |
| --- | --- |
| Premier instantane | 44,26 Mio, depot 46 Mo |
| Deuxieme execution (rien n a change) | **24 Ko** ajoutes au depot |
| Restauration de controle | 172 objets medias + metadonnees, **sha256 identique octet pour octet** |

> Les seules differences a la restauration etaient dans `.minio.sys/` (bloom cycle, caches
> d usage, corbeille), que MinIO reecrivait en permanence - mesure valable pour l epoque MinIO
> de ce depot restic. Ce n etaient pas des donnees.

**Bascule prise le 2026-08-11 : ce depot est desormais la SEULE sauvegarde des medias.**
L etape 3 de `backup.sh` (le tar de MinIO) est supprimee, et le membre `minio_data.tar.gz`
a ete retire des 15 archives deja sur disque - sans toucher aux dumps qu elles contiennent,
ce qui est la raison pour laquelle ces archives n ont PAS ete supprimees : elles portent
l unique historique de sauvegarde des bases.

| Mesure | Avant | Apres |
| --- | --- | --- |
| `/home/canari/backups` | 1019 Mo | **133 Mo** (dont 46 Mo de depot restic) |
| Miroir offsite | 1019 Mo | **133 Mo** |
| Archive nocturne type | 70-76 Mo | 3-4 Mo |

Le gain immediat en disque est modeste (87 Go etaient libres). Ce que la bascule change est
la **pente** : le cout d une nuit passe du volume entier a ce qui a reellement change.

Le mot de passe du depot vit dans `/home/canari/.config/canari/restic-password` (0600) et
**pas** dans `infrastructure/.env` : la CD regenere ce fichier a chaque deploiement, et un
depot restic dont le mot de passe change est illisible pour toujours. Ce fichier doit etre
copie hors de la machine : sans lui, le depot ET son miroir offsite sont perdus. Si le
fichier est absent, le script s arrete au lieu d en generer un (sinon il creerait
silencieusement un second depot).

Restaurer depuis ce depot :

```bash
docker run --rm --user "$(id -u):$(id -g)" \
  -v /home/canari/backups/restic-objects:/repo \
  -v /home/canari/.config/canari/restic-password:/pw:ro \
  -v /tmp/restore:/out \
  -e RESTIC_PASSWORD_FILE=/pw -e RESTIC_REPOSITORY=/repo \
  restic/restic:latest restore latest --target /out
```

## Restauration / migration vers un nouveau serveur

1. Lancer la CD (`main`) : elle genere les `.env` et demarre la stack Canari.
   **Elle ne demarre PAS Authentik** - aucun pipeline ne l a jamais fait depuis
   son demenagement, et cette ligne le pretendait jusqu au 2026-09-24. La stack
   `miconnect` se remonte a la main, cf [../authentik/](../authentik/).
2. Restaurer la derniere sauvegarde depuis le serveur offsite :

```bash
./infrastructure/backup/restore.sh --latest-from-mitv --yes
```

Ou depuis une archive locale precise :

```bash
./infrastructure/backup/restore.sh /home/canari/backups/canari-backup-AAAAMMJJ-HHMMSS.tar.gz --yes
```

> La restauration est **destructive** : elle ecrase les donnees actuelles.
> Elle exige le drapeau `--yes`.

> **Le core-service doit tourner** : avant d ecraser la base, `restore.sh` lui fait
> lire le journal d effacements courant, puis le lui rend une fois la base restauree
> pour effacer a nouveau les comptes que l archive precede (sans quoi elle les
> ressusciterait). Un export impossible arrete tout avant la moindre ecriture, et
> l entree publique (`frontend`) reste arretee de l export au rejeu.
> **Migration** : le journal courant est celui de l ANCIEN serveur. L y exporter
> (`docker compose -f infrastructure/docker-compose.prod.yml exec -T core-service bun dist/account-erasure/restore-replay.js export > journal.json`),
> le copier, puis lancer `ERASURE_JOURNAL_FROM=journal.json ./infrastructure/backup/restore.sh ...`
> ([account-erasure](../../docs/wiki/account-erasure.md#a-restore-replays-the-erasures)).

## LE CORRECTIF ETAIT DANS LE DEPOT ET LA BOITE NE L AVAIT JAMAIS EU - 2026-09-24

Mesure sur la machine de production le jour ou Authentik a demenage vers l hote
mutualise, en verifiant ce que la sauvegarde allait sauvegarder ce soir-la.

**Le checkout `/home/canari/canari` etait reste a `0.18.22`.** Le script qui
tournait chaque nuit ne connaissait pas `MICONNECT_SSH_HOST` - la variable n y
apparaissait pas une seule fois - et se contentait toujours du `WARN conteneur
Authentik absent - ignore` que la section precedente decrit comme corrige. La
preuve tenait en une commande : la derniere archive contenait `MANIFEST.txt`,
`media_meta.tar.gz` et `postgres_auth_db.sql.gz`, et rien d autre. Aucune cle a
commande forcee n existait non plus sur cette boite.

**SEULE UNE PUBLICATION DE VERSION MET CE CHECKOUT A JOUR.** Le deploiement de
production fait bien un `git reset --hard` ici - ce n est donc pas un repertoire
oublie. Mais il ne tourne qu au moment ou une version STABLE est publiee, et la
derniere etait `0.18.22`. Les scripts de sauvegarde, eux, s executent depuis les
fichiers de ce repertoire chaque nuit, par une crontab utilisateur. Donc **un
correctif apporte a `infrastructure/backup/` reste inerte jusqu a la prochaine
publication**, meme fusionne, meme avec un pipeline vert. C est exactement "un
correctif fusionne n est pas un correctif livre", et l ecart se compte ici en
nuits de sauvegarde.

**ET LE `.env` EST REGENERE A CHAQUE DEPLOIEMENT**, par `cp infrastructure/.env.example
infrastructure/.env` suivi des secrets reinjectes. Une valeur posee a la main dans
`infrastructure/.env` NE SURVIT PAS a la prochaine publication : elle disparait, le
defaut du script reprend, et personne n est prevenu. C est pour cela que
`MICONNECT_SSH_HOST` est desormais dans `.env.example`, qui est versionne, et que
le defaut du script a suivi la machine. **Un defaut qui pointe une machine ou
tourne encore une copie FIGEE est pire qu un defaut absent** : il produit une
sauvegarde qui reussit et qui ment.

**Ce qui a ete fait le 2026-09-24**, dans cet ordre, et chaque etape verifiee :

| Geste | Verification |
| --- | --- |
| Sauvegarde manuelle immediate, avant tout le reste | 230 `CREATE TABLE`, gzip valide, copiee sur le serveur offsite |
| `git pull` du checkout | passe de `0.18.22` a `21cbf3d4e` |
| Cle dediee `~/.ssh/authentik_backup` sur la boite applicative | ed25519, sans phrase de passe |
| `authentik-pg-dump` installe sur l hote cible, commande forcee + `restrict` | dump de 230 tables obtenu depuis `canari` |
| `MICONNECT_SSH_HOST=authentik-target` dans `infrastructure/.env` | alias porte par `~/.ssh/config`, `known_hosts` prealimente |
| Sauvegarde complete rejouee | archive de 54M, `authentik_db.sql.gz` present, manifeste le nommant |

**LA MACHINE VISEE A CHANGE, ET LA PHRASE "VIDER LA VARIABLE" NE S APPLIQUE PLUS.**
Le plan de migration prevoyait qu a la reunion des deux stacks `MICONNECT_SSH_HOST`
redevienne vide. Ce n est vrai qu une fois Canari arrive sur l hote cible : entre
les deux, Authentik est parti et Canari est reste, donc le saut SSH est plus
necessaire qu avant, simplement dans une autre direction.

### La liste blanche a ete attaquee, pas seulement lue

`restrict` et la commande forcee ont ete eprouves depuis la boite applicative, et
un mecanisme de securite non attaque n est qu une intention :

| Tentative | Resultat |
| --- | --- |
| `ssh <alias> whoami` | octets gzip d un dump - la commande demandee est ignoree |
| Session interactive (`ssh -T`) | idem, le dump |
| Redirection de port `-L` vers `127.0.0.1:9000`, sollicitee pendant la session | rien ne passe, 25 tentatives |
| **Temoin** : meme client, meme mecanisme, cle SANS commande forcee | la banniere `SSH-2.0-OpenSSH_<version>` traverse |

Le temoin est ce qui rend le "rien ne passe" lisible : sans lui, il aurait aussi
bien pu decrire un tunnel jamais ouvert - la forme exacte d une mesure de
pare-feu ratee le 2026-09-24 au matin.

### Et l echec a ete provoque, pas suppose

Une source configuree et injoignable doit faire **echouer** la sauvegarde. Cette
branche n avait jamais tourne. En pointant la variable sur un hote inexistant :
code de sortie `1`, `ERROR dump Authentik impossible`, et **aucune archive
ecrite**. Le `.env` a ete restaure dans la meme commande, par un `trap`.
