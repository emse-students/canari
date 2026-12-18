# Diagnostiquer un problème

## 1. Qui est touché ?

| Symptôme | Premier réflexe |
| --- | --- |
| une personne seulement | lui demander d'envoyer son journal : Réglages > À propos > journal de diagnostic ([détail](../../wiki/app-log-submission.md)) |
| tout le monde, tout le site | la production répond-elle ? `GET /api/version` (sans connexion) renvoie la version déployée et les réglages de la plateforme, que `core-service` lit lui-même : une réponse 200 prouve que ce service tourne, pas que toute la chaîne va bien |
| depuis la dernière publication | consulter les dernières exécutions CI (`gh run list`) et la dernière version publiée |
| seulement sur mobile | vérifier la version de l'application et la version minimale exigée par la plateforme |
| un paiement | la page Lydia de l'administration et le journal de `core-service` |

## 2. Lire les journaux

Chaque fonction logue à l'entrée, aux décisions et aux erreurs. Sur la machine, les services tournent
dans Docker : `docker compose ... logs <service>`. L'accès à la machine est décrit **dans les notes
privées d'exploitation**, jamais dans ce dépôt.

## 3. Règles de méthode

- **Observer avant de lire le code** : reproduire, regarder le journal, puis chercher.
- **Une ligne de journal inexpliquée est un défaut en amont**, jamais du bruit à ignorer.
- Une anomalie sur un appareil se vérifie sur un appareil ; un test vert ne prouve pas que ça marche.
- Un code HTTP 401 ou 403 est une réponse ; une coupure réseau n'en est pas une : ne déconnectez
  jamais quelqu'un pour une coupure.

## 4. Où chercher la cause

Chaque zone a sa page de référence avec ses règles : [index du wiki](../../wiki/index.md),
[règles durables](../../wiki/durable-rules.md), [infrastructure](../../wiki/infrastructure/nginx.md).
Signaler : ouvrez une *issue* GitHub avec la version de l'application, la plateforme et le journal.
