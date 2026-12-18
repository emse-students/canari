# Lancer Canari chez soi

> Un **mode démo** (l'interface seule, sans Docker ni Rust) est en préparation : quand il existera, ce
> sera la première étape de cette page. En attendant, voici l'installation complète, celle qui marche
> aujourd'hui. Pour proposer un changement ensuite, lisez [CONTRIBUTING.md](../../../CONTRIBUTING.md).

## Ce qu'il faut sur la machine

Docker et Docker Compose, [Bun](https://bun.sh/), [Rust](https://rustup.rs/) (version indiquée dans
`rust-toolchain.toml`), Node.js (seulement pour les tests des services) et `make`.

## Les étapes

```bash
git clone https://github.com/emse-students/canari.git
cd canari

./scripts/setup-env.sh   # crée infrastructure/.env et frontend/.env avec des secrets aléatoires
make install             # dépendances, puis génération du module de chiffrement (WebAssembly) et du protobuf
make run-services        # démarre les services dans Docker (base, cache, services, Nginx)

cd frontend && bun run dev   # l'interface, sur http://localhost:1420
```

- Le module de chiffrement et le protobuf sont **générés**, jamais committés. Après un changement dans
  `frontend/mls-core`, `frontend/mls-wasm` ou `libs/proto/canari.proto` : `cd frontend && bun run generate`.
- Toujours passer par Nginx (le point d'entrée) : appeler un service directement ne teste rien, car
  c'est Nginx qui authentifie.
- Pour recharger les services après un changement : `make reload-services`.

## Si ça ne démarre pas

| Symptôme | Piste |
| --- | --- |
| `frontend has no node_modules` | `cd frontend && bun install --frozen-lockfile` |
| erreur sur le module WebAssembly manquant | `cd frontend && bun run generate` |
| un service ne répond pas | `docker compose` ou [diagnostiquer un problème](diagnostiquer.md) |

Références : [développement](../../wiki/development.md), [architecture](architecture.md).
