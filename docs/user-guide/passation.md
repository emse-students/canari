# Passation : reprendre Canari chaque année

> Pour les deux ou trois responsables qui partent, et pour celles et ceux qui arrivent. Ce dépôt est
> **public** : il ne contient ni identifiant, ni nom de personne, ni adresse de machine, ni secret.
> Tout cela est dans **les notes privées d'exploitation**, transmises de main en main.

## La cible : les comptes appartiennent à l'association

Décision du propriétaire du projet (2026-12-16) : les comptes importants (Google Play, App Store,
Cloudflare, GitHub) appartiennent à **l'association**, jamais à une personne. Chaque année, les deux ou
trois nouveaux responsables y sont **invités**, et les partants y sont **retirés**. Personne ne
prête son compte personnel au projet.

La bascule des comptes actuels vers l'association est suivie dans le tableau « Dû à l'utilisateur » ([backlog](../wiki/backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)).

## 1. Les types d'accès à transmettre

| Type d'accès | À quoi il sert, en une phrase | À retirer au partant |
| --- | --- | --- |
| Dépôt GitHub et organisation | C'est là que vit le code : on y relit les changements, on y publie les versions et on y garde les secrets de la chaîne de publication. | oui : rôle dans l'organisation |
| Google Play Console | C'est la boutique des applications Android : on y publie les versions et on y lit les mesures de qualité. | oui : utilisateur de la console |
| App Store Connect et compte développeur Apple | C'est la boutique des applications iPhone : on y publie les versions et on y gère les certificats de signature. | oui |
| Cloudflare | C'est la porte d'entrée du site : il gère le nom de domaine, la connexion publique vers la machine et le relais des appels audio et vidéo. | oui |
| Fournisseur d'identité (MiConnect) | C'est lui qui vérifie qui est connecté à Canari : on y règle les connexions. | oui |
| Machine de production (SSH) | C'est l'ordinateur où tourne Canari : on s'y connecte pour lire les journaux ou restaurer une sauvegarde. | oui : retirer sa clé publique |
| Sauvegardes hors site | Ce sont les copies de secours des données, gardées ailleurs : elles servent à tout remettre en état après une panne grave. | oui : retirer sa clé |
| Paiement Lydia (compte prestataire) | C'est le compte qui encaisse les paiements des associations : ses clés autorisent les paiements. | à renouveler si une personne les détenait |
| Notes privées d'exploitation | C'est le dossier hors dépôt qui garde les adresses, comptes et mots de passe que ce dépôt public ne peut pas contenir. | retirer l'accès au dossier |
| Contacts de la DSI de l'école | Ce sont les personnes qui autorisent ce qu'on installe sur la machine partagée de l'école. | transmettre la liste de contacts |


**Plateforme Canari** : retirer aussi le rôle d'administrateur de la personne qui part.

## 2. Ordre des transferts (sans jamais laisser le projet sans administrateur)

Pour chaque compte, toujours dans cet ordre :

1. **Créer l'accès de l'association** (compte ou rôle d'organisation) et vérifier qu'il se connecte.
2. **Inviter les nouveaux responsables** comme administrateurs, vérifier qu'ils se connectent.
3. **Transférer la propriété** à l'association, ou la confirmer.
4. **Faire un geste réel** avec le nouvel accès (voir la colonne « preuve »).
5. **Seulement alors, retirer** les partants. Il y a toujours au moins deux administrateurs.

## 3. Ce que chaque transfert casse

| Compte | Ce que le dépôt en lit | Ce qui casse si on transfère mal | Preuve après transfert |
| --- | --- | --- | --- |
| GitHub | `AUTOMERGE_APP_*` (application de fusion automatique, listée dans le contournement du jeu de règles de `main`), `DEPENDABOT_ALERTS_TOKEN`, les secrets et environnements `production`/`development`, les exécuteurs auto-hébergés | l'application doit être installée sur la **nouvelle** organisation et rester dans `bypass_actors`, sinon plus rien ne fusionne ni ne se publie ; un jeton personnel créé par un partant devient mort à son départ ; les secrets ne se transfèrent pas : ils sont à recréer ([MIGRATION](../../infrastructure/MIGRATION.md)) | une PR de test fusionne seule |
| Google Play | `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, clé de signature d'envoi `ANDROID_KEYSTORE_BASE64` et ses mots de passe | le compte de service doit être invité dans la **nouvelle** console avec les droits de publication ; la clé de signature ne change pas, elle suit l'application : ne jamais la perdre | une pré-version atteint les testeurs |
| App Store | `APP_STORE_CONNECT_API_KEY_P8`, `_KEY_ID`, `_ISSUER_ID`, `APPLE_CERTIFICATE_*`, `APPLE_PROVISIONING_PROFILE*`, `APPLE_TEAM_ID`, `APNS_VOIP_*` | une clé d'API est liée à l'équipe ; changer d'équipe change l'identifiant d'équipe, le certificat, les profils et la clé d'appels : tout est à régénérer et à réécrire dans les secrets | une pré-version atteint TestFlight |
| Cloudflare | `CLOUDFLARE_*` (appels, relais, purge de cache, analyses), le tunnel public, le groupe d'accès des pages d'administration | un jeton d'API appartient à un utilisateur ou au compte : le recréer au niveau du **compte**, puis réécrire le secret **et redéployer** (tant que le consommateur n'est pas redéployé, il garde l'ancienne valeur) | un appel de test, le site répond |
| Firebase | `FIREBASE_SERVICE_ACCOUNT_JSON`, `GOOGLE_SERVICES_JSON` | si le projet change de propriétaire, les notifications Android s'arrêtent tant que la clé n'est pas réécrite | une notification de test |
| MiConnect | `AUTHENTIK_*`, `MICONNECT_*` | rotation de ses secrets : suivre [authentik](../wiki/infrastructure/authentik.md) | une connexion de test |
| Machine et sauvegardes | clé de déploiement de l'exécuteur, mot de passe du dépôt de sauvegarde (jamais dans GitHub) | la sauvegarde n'est lisible qu'avec son mot de passe : il doit exister en copie **hors** de la machine | une restauration d'essai |

## 4. Ce qu'un responsable doit savoir faire

| Geste | Où c'est écrit |
| --- | --- |
| **Publier une version** (pré-version, puis stable) | [workflow de développement](workflow-developpement.md), [cicd](../wiki/cicd.md) |
| **Revenir en arrière** | on republie la dernière bonne étiquette ; une migration appliquée ne se défait pas : [cicd](../wiki/cicd.md#a-rollback-across-the-replica-lists) |
| **Restaurer une sauvegarde** | [backup](../wiki/infrastructure/backup.md#restore), [toutes les sauvegardes](../wiki/infrastructure/every-backup-and-who-holds-its-copy.md) |
| **Renouveler des secrets** | table « où vit chaque secret » de [MIGRATION](../../infrastructure/MIGRATION.md) ; réécrire le secret puis redéployer |
| **Reconstruire sur une nouvelle machine** | [MIGRATION](../../infrastructure/MIGRATION.md) |
| **Diagnostiquer** | [diagnostiquer](prise-en-main/diagnostiquer.md) |
| **Relever la version minimale des clients** | quand les deux magasins servent la dernière mise à jour ([legacy-compatibility](../wiki/legacy-compatibility.md)) |

## 5. Les échéances datées

| Quoi | Quand | Conséquence si oubliée |
| --- | --- | --- |
| Profils de signature Apple (distribution, banc d'essai) | une fois par an ; dates dans [mobile](../wiki/frontend/mobile.md) | plus de publication iOS |
| Adhésion au programme développeur Apple | chaque année | l'application sort du magasin |
| Certificat de distribution Apple | à son échéance | plus de publication iOS |
| Jetons d'API et clés de compte de service | à chaque départ, et à leur échéance | publication, notifications ou appels en panne |
| Nom de domaine et zone DNS | à leur échéance | le site disparaît |
| Version minimale des clients | après chaque stable servie par les deux magasins | d'anciens clients restent tolérés |
| Mises à jour de dépendances et alertes de sécurité | chaque semaine | une stable est refusée si une faille touche ce qu'elle livre |
| Autorisations de la DSI (machine partagée) | avant toute installation ou réglage de sécurité | on ne touche à rien sans leur accord écrit |

## 6. Un premier mois suggéré

1. **Semaine 1 : comprendre.** Lire [prendre Canari en main](prise-en-main/index.md) et [Nos principes](../principes.md).
   Se connecter à tous les accès reçus. Lire [CONTRIBUTING.md](../../CONTRIBUTING.md).
2. **Semaine 2 : voir la chaîne tourner.** Ouvrir une petite PR en brouillon, regarder la CI, poser le label
   `ready-to-merge`, la faire approuver par un mainteneur (elle fusionne alors toute seule) ; lire un journal de la production avec un ancien responsable à côté.
3. **Semaine 3 : publier.** Avec un ancien responsable, publier une pré-version puis constater son
   arrivée sur le site de test et chez les testeurs.
4. **Semaine 4 : l'urgence.** Faire une restauration d'essai de sauvegarde, répéter un retour en
   arrière, relire les échéances ci-dessus et poser les rappels dans un calendrier commun.

À la fin du mois, les partants sont retirés de tous les accès du tableau 1.
