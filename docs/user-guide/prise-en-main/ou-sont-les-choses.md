# Où sont les choses

| Je cherche... | Dossier |
| --- | --- |
| l'interface (pages, composants, textes) | `frontend/src/routes`, `frontend/src/lib` |
| les textes affichés, en français et en anglais | `frontend/messages/fr.json`, `en.json` (Paraglide) |
| le chiffrement | `frontend/mls-core`, `frontend/mls-wasm` |
| l'application mobile et bureau (Tauri) | `frontend/src-tauri` |
| un service serveur | `apps/<service>/src` (voir [l'architecture](architecture.md)) |
| les migrations de base de données | `apps/<service>/src/migrations` |
| les formats partagés entre services | `libs/contracts`, `libs/proto` |
| le déploiement, Nginx, les sauvegardes | `infrastructure/` |
| la CI et les publications | `.github/workflows`, `.github/scripts` |
| les outils de mesure et de test | `tools/` |
| la documentation technique | `docs/wiki/` (anglais) |
| les guides | `docs/user-guide/` (français) |
| ce qui a changé | `CHANGELOG.md`, `changelog.d/` |
| ce qui est prévu | `docs/wiki/backlog.d/`, `docs/wiki/plan.md` |

## Pour retrouver une fonction

1. Cherchez son nom dans [la carte du wiki](../../wiki/index.md).
2. La page décrit les fichiers à ouvrir. Sinon, cherchez la route ou le texte affiché dans le code.
3. Les règles apprises à la dure sont dans [durable-rules](../../wiki/durable-rules.md), classées par
   zone : lisez la section de la zone avant de la modifier.

## Vocabulaire

Le [glossaire](../../wiki/glossary.md) définit les mots du projet (graine, MiConnect, estate...).
