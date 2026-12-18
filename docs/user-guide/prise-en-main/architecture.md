# L'architecture, simplement

Canari est un **monorepo** : un seul dépôt contient l'application (le *frontend*) et six petits
serveurs (les *services*). Chaque service a un métier précis.

```
  Téléphone, navigateur, application de bureau
                     |
                     v
          Nginx  (la seule porte d'entrée)
          vérifie qui vous êtes, puis aiguille
                     |
   +---------+-------+--------+-----------+-----------+
   |         |                |           |           |
 chat-     chat-            core-       social-     media-      call-
 gateway   delivery         service     service     service     service
 (temps    (messages        (comptes,   (posts,     (photos,    (appels
  réel)     en attente)      paiement)   salons,     vidéos,     audio et
                                         formulaires) fichiers)   vidéo)
   |         |                |           |           |
 Redis    PostgreSQL + Redis  PostgreSQL  PostgreSQL  stockage objet

  Identité : Authentik (la connexion "MiConnect") - Appels : relais Cloudflare
```

## Le rôle de chaque pièce

- **Frontend** : l'interface (SvelteKit), emballée par Tauri pour mobile et bureau. Tout le
  chiffrement s'y fait, dans un module Rust compilé en WebAssembly.
- **Nginx** : le seul point d'entrée public. Il demande à `core-service` « cette personne est-elle
  connectée ? » avant de laisser passer une requête.
- **chat-gateway** (Rust) : la connexion temps réel (WebSocket), la présence.
- **chat-delivery-service** : garde les messages chiffrés pour les appareils hors ligne, gère les
  groupes, les notifications push.
- **core-service** : la connexion, les profils, les paiements Lydia, les réglages de la plateforme.
- **social-service** : le fil, les communautés et salons, les associations, les formulaires, l'agenda.
- **media-service** : les fichiers chiffrés (le serveur ne voit que des blocs opaques).
- **call-service** (Rust) : les appels de groupe.

## Pourquoi cette forme

Le serveur ne peut pas lire les messages (voir [le chiffrement](chiffrement.md)) : il les transporte
et les range. Chaque service peut donc être remplacé un par un pendant qu'on s'en sert, sans couper
personne.

Référence technique : [architecture](../../wiki/architecture.md), [services](../../wiki/services/chat-delivery.md),
[nginx](../../wiki/infrastructure/nginx.md).
