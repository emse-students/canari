# Authentik (stack `miconnect`)

Fournisseur d identite OIDC de Canari.

## Ou elle tourne, et par quoi elle est deployee : sa VERSION et sa configuration par la release, le reste a la main

**Depuis le 2026-11-13, la release deploie sa VERSION** (le proprietaire : *"Pourquoi on a du
authentik dans notre repo si ce n'est pour ça ?"*) : l image de `server` et `worker`, ecrite en
LITTERAL dans `compose.yml` pour que Dependabot la suive. Un pre-release met la stack de TEST
(projet `miconnect-test`) sur cette version, une stable la PRODUCTION (projet `miconnect`), par
`deploy-stack.sh` : rien ne redemarre si ce qui TOURNE est deja la version epinglee ; sinon dump de
la base, ligne `AUTHENTIK_TAG` du `.env` reecrite, `server` et `worker` recrees seuls, puis
verification (sante Docker, `/-/health/ready/`, decouverte OIDC) et retour arriere automatique en
cas d echec. Ce pas passe AVANT le deploiement de l estate : un echec arrete la release entiere.
Avant lui, en lecture seule, `deploy-stack.sh preflight` (et `rehearsal` sur un pre-release : la
stack de test doit partir de la version de production) refuse des le debut du job ce qui
l arreterait, en nommant la commande a lancer a la main ; le job quotidien `drift` le lance chaque
matin sur la stack de test, et le job `miconnect-preflight` sur la production : une stable est
refusee avant le bump (porte 8 de `release-preflight.sh`) si ce dernier n a pas reussi sur la
version d authentik qu elle livre. Les deux pas a la main d avant la fusion sont faits (2026-11-20) :
le dry-run de la production, mesure en lecture seule, ne recree rien, et `server` et `worker` de la
stack de test ont ete recrees sur la version qu ils font tourner
([l ordre](../../docs/wiki/infrastructure/authentik-release-deploy.md#rules-in-force)). Les
copies de retour arriere (dump, `.env`, journaux) restent 3 par type et 30 jours au plus (le
proprietaire, 2026-11-19), purgees par chaque release et par le job quotidien `drift`. Le compte du runner doit pouvoir lire et ecrire le `.env` de chaque stack
([MIGRATION](../MIGRATION.md)). Le detail et ses raisons : le
[wiki](../../docs/wiki/infrastructure/authentik-release-deploy.md).
Depuis le 2026-11-30, une stable ecrit AUSSI dans le `.env` de production
`AUTHENTIK_CACHE__TIMEOUT_FLOWS=0` et `AUTHENTIK_CACHE__TIMEOUT_POLICIES=0` (`deploy-stack.sh set-caches`,
`server` et `worker` recrees une seule fois), et refuse ses blueprints tant que les deux conteneurs ne
tournent pas avec (`deploy-stack.sh caches`) : le flux d autorisation decide au plan si les conditions ou
l etape Alumni sont dues, et un plan en cache pourrait en omettre une
([wiki](../../docs/wiki/infrastructure/authentik-terms-of-use.md)).
Ce qui suit decrit le RESTE de la stack, qui est toujours deploye a la main.

**Cette stack a rejoint l hote mutualise le 2026-09-24** : elle tourne dans
dans le dossier de la stack sur l hote de production, publiee sur `127.0.0.1:9000`, et le nginx
de l hote termine TLS devant elle. Elle a eu sa propre VM du 2026-06-22 au
2026-09-24, et **aucun pipeline n en deploie le fichier compose ni le `.env`** (seule la ligne de
version, depuis le 2026-11-13, et les deux lignes de cache, depuis le 2026-11-30).

> **L ancienne VM n est pas vide, et ce n est pas un oubli.** Son PostgreSQL y
> tourne encore avec une copie FIGEE de la base, comme retour arriere ; seuls
> `server` et `worker` sont arretes. Elle porte aussi le RELAIS qui fait suivre
> `9000` vers l hote cible, parce que le tunnel Cloudflare y pointe toujours -
> c est ce qui rend la bascule, et son retour, locaux a cette machine.
> **Consequence a ne pas rater : une sauvegarde qui viserait encore l ancienne VM
> reussirait en copiant une base morte.**

Ce fichier annoncait le contraire jusqu au 2026-09-24 : il decrivait un job
`deploy-to-server` de `.github/workflows/deploy.yml` qui copiait le `compose.yml`
ci-contre vers `/home/canari/miconnect/` et generait son `.env`. **Ni ce
workflow ni ce job n existent** - les workflows visibles sont `ci`, `release`,
`arm-auto-merge` et `scheduled`, et une recherche de `infrastructure/authentik`
dans `.github/` ne renvoie rien (mesure le 2026-09-24). Les seuls secrets
`AUTHENTIK_*` que la CD manipule encore sont ceux du CLIENT OIDC, poses dans le
`.env` de l application : `AUTHENTIK_BASE_URL`, `AUTHENTIK_CLIENT_ID`,
`AUTHENTIK_CLIENT_SECRET`. Rien qui construise le fournisseur.

**Le `compose.yml` de ce dossier est donc une REFERENCE DE RECONSTRUCTION, pas
un artefact deploye**, et il a derive de celui qui tourne :

| | Ce dossier | L ancienne VM | L hote cible, depuis le 2026-09-24 |
| --- | --- | --- | --- |
| Image | `ghcr.io/goauthentik/server` | `docker.io/authentik/server` | `ghcr.io/...` - **ce fichier** |
| Version | `2026.11.0` (depuis `2026.8.6`, le 2026-12-05), deployee par la release depuis le 2026-11-13 | `2026.8.0` | `2026.8.5` en production (mise a jour a la main le 2026-11-13 depuis `2026.8.0`, mesure le 2026-11-20), puis par la release |
| Volume | `database_18` (nomme `miconnect_database_18` par le projet) | `miconnect_database`, `external: true` | `database_18` depuis le passage a PostgreSQL 18 du 2026-10-31 ; l ancien volume (16) a ete supprime le meme jour |

**La derive est fermee : c est ce `compose.yml` qui tourne maintenant**, au `.env`
pres - et la version, que ce fichier portait en avance, est depuis le 2026-11-13 celle que la
release deploie ; le job quotidien `drift` de `scheduled.yml` signale toute image qui tourne
autrement que la release l a epinglee. La CI (`test-blueprints.sh`,
vierge et mise a niveau) a valide les blueprints sur cette version. Les deux images ne se ressemblent pas, elles sont la MEME - `RepoDigests`
identiques (`sha256:7421753c...`), verifie le 2026-09-24 apres une fausse alerte
ou c est le digest de CONFIG local, propre a chaque machine, qui avait ete compare.

**La version etait `2026.2.2` ici, et c est le piege que cette ligne ferme** :
les migrations Django d Authentik ne se rejouent pas a l envers, donc quelqu un
qui aurait relance ce fichier tel quel contre le volume existant aurait tente de
faire reculer le schema de six versions. Une reference qui ne peut pas etre
lancee est inutile ; une reference qui peut etre lancee et casse la base est
pire.

## La configuration est dans `blueprints/`, et c est la release qui l applique

Depuis le 2026-09-30, tout ce qui avait ete construit a la main dans l admin
(flows, stages, prompts, policies, mappings, sources, providers, applications,
la brand et sa CSS) est decrit par les sept blueprints de `blueprints/`, numerotes
dans l ordre de leurs dependances. **Une modification faite dans l admin est
ecrasee a la release stable suivante** : elle se fait dans ces fichiers, par une
pull request.

`apply-blueprints.sh` les applique depuis la machine ou tourne le conteneur. Les
blueprints voyagent sur stdin avec `apply-blueprints.py`, donc rien n est monte ni
copie dans `<miconnect-dir>`. **Un fichier de `blueprints/held/` n est jamais
envoye** et chaque execution le nomme : c est une decision de l utilisateur,
levee par un `git revert`. Le dossier est vide depuis le 2026-11-18 : `45-consent.yaml`
(les conditions d utilisation) en est sorti, et sa retenue hors de la production est
desormais le `authorization_flow` de chaque provider dans `50-providers.yaml` (dev et
local demandent les conditions, la production non - voir
[authentik](../../docs/wiki/infrastructure/authentik-terms-of-use.md)) :

```sh
bash apply-blueprints.sh dry-run    # applique dans une transaction, affiche le diff, annule
bash apply-blueprints.sh apply      # la meme chose, et valide
bash apply-blueprints.sh snapshot   # l etat normalise de chaque objet nomme, sans rien changer
# depuis un poste de travail :
AK_REMOTE="ssh <production-host>" bash apply-blueprints.sh dry-run
```

Le profil des comptes (WP1, `docs/wiki/profiles-and-access.md`) s ecrit avec
`migrate-profile.sh dry-run|apply`, meme transport (`ak-shell.sh`). Il n ecrit un profil
que la ou il n y en a pas, donc on peut le relancer sans risque ; verifier le dump
`authentik_db` du jour avant `apply`.

| Qui | Quoi |
| --- | --- |
| la CI (`test-miconnect-blueprints`) | `test-blueprints.sh` : un Authentik VIERGE demarre avec ce `compose.yml`, les blueprints y sont appliques deux fois, et la seconde doit dire `0 change(s)` |
| la CI, ensuite | `test-enrollment-flow.py` : le parcours d inscription est PILOTE par l executeur d authentik (un eleve, un personnel, un cumul, un refus), pas seulement ses politiques evaluees |
| un pre-release (`serve-dev.yml`) | `dry-run` contre la prod : le diff que la stable appliquera, rien d ecrit (le dev se connecte au MiConnect de prod) |
| une release stable (`serve-prod.yml`) | `apply`, en une transaction : un echec laisse MiConnect intact et fait echouer le job |

**Ce qui n y est PAS, volontairement** : les utilisateurs et les groupes (la
population, pas la configuration), les secrets clients des providers (un champ
qu un blueprint ne nomme pas n est pas touche, donc ils ne quittent jamais la base
et n entrent jamais dans ce depot public), le certificat de signature (cree au
demarrage), et les objets par defaut d Authentik. La sauvegarde de la base reste
ce qui les restaure. Le pourquoi de chaque choix, et les pieges d Authentik
trouves en l ecrivant, sont dans le [wiki](../../docs/wiki/infrastructure/authentik-blueprints.md).

**Les pages d erreur rendues par le serveur (404 en tete) ont leur titre en anglais chez authentik** :
`custom-templates/if/error.html` les remplace en francais. La release ne le copie PAS : a la main, a
cote du `compose.yml` de chaque stack (`custom-templates/if/`), puis `docker compose restart server`.

## Deux choses retirees le 2026-09-24, avant le demenagement

**Le socket Docker n est plus monte dans le worker.** Authentik ne s en sert que
pour piloter des outposts en CONTENEURS, via une connexion de service Docker. Le
seul outpost declare ici est l **Embedded Outpost**, qui tourne dans le conteneur
serveur et n a besoin d aucun socket ; la connexion de service existe bien en base
et **aucun outpost ne la reference** - verifie AVANT la suppression, pas apres :

```sh
docker exec miconnect-postgresql-1 psql -U authentik -d authentik   -c 'SELECT name, type, managed, service_connection_id FROM authentik_outposts_outpost;'
```

Ce que le montage coutait : sur une machine partagee avec d autres locataires,
c est un controle equivalent-root sur TOUT le demon Docker, le leur compris. Il
reste une connexion de service qui pointe vers un socket absent - elle
n orchestre rien et s affichera en erreur dans l admin.

**Le port `9443` n est plus publie, et il n avait aucun consommateur.** L ingress
du tunnel atteint la stack en clair - lu sur le
connecteur lui-meme (l API Cloudflare ne voyant pas les tunnels). Sur l hote partage,
TLS est termine par le nginx de l hote avec le certificat DSI, comme pour les
autres estates.

`AUTHENTIK_PUBLISH` remplace `COMPOSE_PORT_HTTP` et `COMPOSE_PORT_HTTPS` : elle
porte l ADRESSE entiere, pas seulement le port, pour qu un demenagement la lie a
`127.0.0.1:9000` sans toucher au `compose.yml`.

**Depuis le 2026-11-25, `AUTHENTIK_PUBLISH` est l adresse du service `gate`**, un nginx genere depuis
`libs/leave-in-app-browser/` qui repond a une page demandee depuis le navigateur integre de
Messenger, Facebook, Instagram ou Threads par une page qui renvoie vers le vrai navigateur, et
transmet tout le reste a authentik sans rien changer. Le serveur ne publie plus que
`AUTHENTIK_DIRECT_PUBLISH` (un port ephemere de la loopback par defaut), la porte des sondes de
`deploy-stack.sh`. La release ne deploie PAS ce service : sa mise en place en production est un geste
a la main, decrit dans
[leaving-in-app-browsers](../../docs/wiki/frontend/leaving-in-app-browsers.md#miconnect-in-production---the-hand-step).

**Les deux registres servent la MEME image**, verifie par digest de manifeste et
non par le champ `Id`, qui est le digest de configuration local et differe d une
machine a l autre : `sha256:7421753c...` des deux cotes pour `2026.8.0`.

## Secrets

| Variable | Role |
| --- | --- |
| `PG_PASS` | mot de passe PostgreSQL Authentik |
| `AUTHENTIK_SECRET_KEY` | cle secrete Authentik |
| `MIGALLERY_AVATAR_SIGNING_KEY` | signe l URL d avatar du mapping `avatar` - la meme valeur que le secret `AVATAR_SIGNING_KEY` de MiGallery |
| `MICONNECT_EDITOR_TOKEN` | cle API du compte de service `miconnect-canari-editor` (voir les utilisateurs et leurs liaisons, ecrire par le seul flow `miconnect-profile-write`, rien d autre), creee par `blueprints/80-profile-editor.yaml` ; la meme valeur est le secret GitHub `MICONNECT_EDITOR_TOKEN` de Canari |
| `MICONNECT_READER_TOKEN` | cle API du compte de service `miconnect-canari-handoff-reader` (LECTURE SEULE : les utilisateurs, les trois applications de la connexion transmise, les flux d'authentification et d'autorisation et leurs etapes, les liaisons de politiques, les reglages), creee par `blueprints/55-handoff-reader.yaml` ; la meme valeur est le secret GitHub `MICONNECT_READER_TOKEN` de Canari, en production seulement (le dev n'en a pas, par decision du 2026-11-11) |
| `MICONNECT_CAS_CONSUMER_SECRET` | secret du client OIDC `miconnect` cree par la DSI sur le CAS, lu par `blueprints/30-sources.yaml` |

Elles vivent dans le `.env` de la boite, a cote du `compose.yml`.

## Donnees et sauvegarde

La base PostgreSQL (volume `miconnect_database_18`, PostgreSQL 18 depuis le 2026-10-31 :
[procedure](../../docs/wiki/infrastructure/authentik.md#database-and-backup)) contient toute la configuration
- providers, applications, utilisateurs, OIDC - et **elle est le seul endroit ou
elle existe**. La perdre, c est un estate applicatif intact dont plus personne ne
peut ouvrir de session.

Elle est sauvegardee par [../backup/](../backup/) (`authentik_db.sql.gz` dans
l archive nocturne). **Elle ne l a pas ete pendant 94 nuits**, du 2026-06-23 au
2026-09-24 : la sauvegarde cherchait le conteneur sur la machine applicative,
d ou il venait de partir. **Le correctif a ete ecrit le 2026-09-23 et n a rien
change la nuit suivante** - il est reste dans le depot, le checkout de production
etant a `0.18.22`. La premiere archive a contenir Authentik date du 2026-09-24.
Pourquoi, et pourquoi la boite applicative n a la-bas qu une cle en lecture, est
dans [../backup/README.md](../backup/README.md).

Les dossiers `data/`, `certs/`, `custom-templates/` portent UN fichier a eux trois
(le fond par defaut, 16 K / 4 K / 4 K le 2026-09-24) : rien a migrer au-dela de la
base. Ils ont quand meme ete transportes, et le fond est bien servi depuis l hote
cible - ce qui est la seule preuve qu ils l ont ete.

## Reconstruire la stack sur une autre machine

1. Copier ce `compose.yml` et ecrire le `.env` (les secrets ci-dessus ; la version est la ligne
   `image:` du fichier, et `AUTHENTIK_VERSION` n est lue par rien). Donner au compte du runner la
   lecture et l ecriture de ce `.env` ([MIGRATION](../MIGRATION.md)), sinon la release suivante
   refuse de deployer la version.
2. `docker compose up -d`, depuis n importe quel dossier - **`name: miconnect` est
   DECLARE dans le `compose.yml` depuis le 2026-09-24**, donc le volume s appelle
   `miconnect_database_18` quel que soit le chemin. Cette ligne manquait : le nom
   etait deduit du DOSSIER, et un dossier nomme autrement aurait demarre sur une
   base VIDE au lieu d echouer. Il n a tenu pendant le demenagement que parce que
   les deux chemins successifs finissaient par `miconnect`, par chance.
3. Restaurer : `./infrastructure/backup/restore.sh --latest-from-mitv --yes`,
   qui s arrete et donne la commande a jouer sur la boite Authentik.
4. `bash apply-blueprints.sh dry-run`, puis `apply` : la base restauree et ce
   depot doivent dire la meme chose, et le diff montre ce qui a change depuis la
   sauvegarde. Sans sauvegarde, `apply` reconstruit toute la configuration sur une
   instance vierge. Il faut alors redonner a chaque application le nouveau secret
   de son provider, parce que ces secrets ne sont pas dans les blueprints.
