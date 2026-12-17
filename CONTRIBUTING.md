# Contribuer a Canari

*English: this guide is in French because Canari is built by students of a French school. The
commands are the same in any language, and every page of [`docs/wiki/`](docs/wiki/index.md) is in
English.*

## En 5 minutes

Canari est fait par des eleves d'abord, et ouvert a tous. Un [code de conduite](CODE_OF_CONDUCT.md) court
s'applique a tout le monde.

1. Cherche un ticket [`good first issue`](https://github.com/emse-students/canari/labels/good%20first%20issue)
   ou [`help wanted`](https://github.com/emse-students/canari/labels/help%20wanted), et dis dans un
   commentaire que tu t'en occupes (un ticket sans commentaire est libre).
2. Un bug ou une idee a toi : ouvre un [ticket](https://github.com/emse-students/canari/issues/new/choose)
   (bug, idee ou question). Une faille de securite ne va **jamais** dans un ticket public : voir
   [`SECURITY.md`](SECURITY.md).
3. Un changement de texte, de doc ou un petit correctif : modifie, ouvre une pull request en
   brouillon, la CI dit si c'est bon. Tu n'as rien a installer pour une page de `docs/`.

Pas de droits d'ecriture sur le depot ? Fais un *fork* et ouvre la pull request depuis lui. Tu ne
peux pas poser le label toi-meme : c'est le mainteneur qui le pose, **apres** avoir approuve ta pull
request (s'il l'a approuvee apres avoir pose le label, il retire le label et le remet : c'est un seul
geste). Alors elle se fusionne toute seule quand `CI passed` est vert, comme les autres. Si tu pousses
apres son approbation, il doit relire et reposer le label. Deux regles de plus pour un fork : (a) la
**premiere** pull request d'un nouveau contributeur attend qu'un mainteneur clique "Approve and run
workflows" avant que la CI ne demarre (c'est normal, ca prend le temps qu'il passe) ; (b) une
pull request d'un fork ne se fusionne toute seule que si elle ne touche que : le code de
`frontend/src/` (`.ts`, `.svelte`, `.css`, `.json`, images png/jpg/webp), les textes
`frontend/messages/*.json`, le code des services `apps/*/src/*.ts` (hors migrations), la documentation
`docs/` (`.md`, images) et `changelog.d/*.md`. **Tu peux ajouter des tests** (`*.test.ts`, `*.spec.ts` :
seulement des fichiers *nouveaux* ; en modifier ou en supprimer un n'est pas arme). Tout le reste n'est
pas arme : `.github/`, `infrastructure/`, `scripts/`, `tools/`, `Makefile`, `package.json`,
`tsconfig*.json`, `.husky/`, les Dockerfiles, les migrations, `frontend/src/test/`, les fichiers de
garde (nom contenant `ratchet`, `allowlist`, `baseline`), les fichiers que des outils importent, les
decisions et regles du wiki (`docs/wiki/decisions/`, `durable-rules.md`, `backlog.d/`), les fichiers
inconnus, les liens symboliques. Un mainteneur qui l'a lue la fusionne alors avec le bouton : ca reste
une approbation, pas un refus. **Mainteneur** : approuver une telle pull request autorise du code qui tournera sur des machines de
confiance (runners de CI, deploiements, builds avec secrets) : relis-la comme telle. Pour retirer une
approbation sur un fork, retire le label (c'est le seul moyen : une relecture d'un fork ne declenche
rien).

## Le chemin d'un changement

```bash
git clone https://github.com/emse-students/canari.git && cd canari
git switch -c fix/ce-que-ca-corrige        # `main` est protegee : pas de push direct
# ... modifie, puis
git commit -am "fix: ce que ca corrige"    # messages "conventional commits" (feat, fix, docs, chore)
git push -u origin HEAD
gh pr create --draft                       # brouillon : la CI tourne, rien ne se fusionne
```

1. **Brouillon.** Tant que la pull request est un brouillon, elle ne se fusionne pas, quoi qu'il arrive.
2. **CI.** Le job `CI passed` regroupe tous les controles. Il faut qu'il soit vert.
3. **Prete.** Quand tu es satisfait du resultat : `gh pr ready` (ou le bouton "Ready for review").
4. **Trois conditions, toutes necessaires.** (a) **ton** label `ready-to-merge` : c'est ton geste, il
   dit "je suis satisfait" ; (b) **l'approbation d'un mainteneur** (un compte "admin" ou "maintain" du
   depot, pas toi) sur le **dernier commit** : une poussee apres l'approbation en redemande une ;
   (c) `CI passed` vert. Alors GitHub fusionne tout seul (squash) et supprime la branche. Retire le
   label et la fusion est annulee. Le statut "Maintainer approval" de la pull request dit si
   l'approbation manque ; il vaut aussi contre le bouton de fusion de GitHub. L'approbation vaut pour
   **un commit** : si tu pousses apres, la fusion est retiree et un mainteneur doit relire (le label,
   lui, reste). Un mainteneur qui a lui-meme pousse sur ta branche ne peut pas l'approuver. Le label
   peut etre pose par toi ou par quelqu'un qui a les droits d'ecriture ; un compte sans ces droits
   (lecture, triage) ne compte pas. Les droits d'ecriture sont donnes un par un par les mainteneurs,
   sur demande, a quelqu'un qu'ils connaissent : au debut, passe par un fork.
5. **Alpha sur `dev`.** Une fusion ne deploie rien. Un mainteneur publie une pre-release
   `vX.Y.Z-alpha.N` qui part sur `dev.canari-emse.fr` et chez les testeurs des stores.
6. **Stable.** Une release `vX.Y.Z` (production et stores) n'est publiee que pour une alpha deja lue
   sur telephone, par un mainteneur. Details : [workflow-developpement](docs/user-guide/workflow-developpement.md).

Les pull requests d'un fork suivent la meme regle (label d'un mainteneur + approbation + `CI passed`), voir plus haut.
Les pull requests du proprietaire du depot et de Dependabot s'arment seules, sans label ni approbation. Une pull
request qui touche aux fichiers reserves au proprietaire (migrations approuvees, workflow d'armement,
garde de release) n'est jamais armee : un mainteneur la fusionne. Un mainteneur peut relire ta pull
request sur demande, avec un resume en francais de ce qu'elle change : demande-le en commentaire.
*Bientot :* des captures avant/apres postees sur les pull requests, et un mode demo qui lance
l'interface sans Docker ni Rust.

## "Je l'ai fait ecrire par une IA"

C'est bienvenu, mais **tu** signes la pull request. Avant de poser `ready-to-merge` :

- relis le diff **ligne par ligne**, comme si un inconnu l'avait ecrit ; supprime ce que tu ne comprends pas ;
- lance le changement, au moins une fois, et regarde-le fonctionner (pas seulement les tests) ;
- un changement visuel : colle une capture avant/apres dans la pull request ;
- un texte visible par l'utilisateur passe par Paraglide (`frontend/messages/fr.json` et `en.json`), jamais en dur ;
- un changement de logique change un test ; une correction se prouve par un test qui echoue sans elle ;
- aucun secret, adresse privee, vrai nom ou identifiant d'utilisateur dans le depot (il est **public**) ;
- coche la ligne "IA" du modele de pull request : ce n'est pas un aveu, c'est pour bien relire.

## Les hooks (a installer une fois)

```bash
cd frontend && bun install --frozen-lockfile    # installe les dependances ET relie git aux hooks suivis de .husky/
# (equivalent: `make install-hooks`, qui demande make)
```

Les hooks sont **legers, pour tout le monde** : le commit formate et lint **les fichiers indexes**,
quelques secondes, deux fils d'execution ; le push lance les controles qui prennent des secondes et
ne fusionne rien. La CI fait tout le reste, et c'est elle qui decide. Aucune variable d'environnement
n'est necessaire (sans `DOCS_PRIVATE_DENYLIST_FILE`, le push dit qu'une moitie du scan des noms prives
n'a pas tourne, et passe ; sur la machine d'un mainteneur, qui a les notes privees, il refuse et donne la
ligne a taper : `export DOCS_PRIVATE_DENYLIST_FILE=none`). Ce que dit chaque refus :

| Message | Que faire |
|---|---|
| `frontend has no node_modules` | `cd frontend && bun install --frozen-lockfile`, puis recommence |
| `formatting or linting ... failed` | l'erreur est affichee juste au-dessus : corrige-la, `git add`, recommence |
| GitHub signale un conflit avec `main` | `git fetch && git merge origin/main`, resous, commit, repousse |
| un controle `FAILED` au push | la fin de son journal est affichee et son chemin aussi ; corrige la cause |

Ne contourne jamais un hook (`--no-verify`) : la CI dira la meme chose, plus tard. La chaine
complete reste une commande a lancer soi-meme avant un changement risque (`make run-ci`, installation
complete requise) : [cicd](docs/wiki/cicd.md#checks-at-commit-at-push-and-in-ci-only).

## Avant de demander la fusion

```bash
cd frontend && bun run lint && bun run format      # il suffit du `bun install` ci-dessus
cd frontend && bun run check                       # demande l'installation complete (`make install`, avec Rust)
```

Ajoute un fichier `changelog.d/<nom-unique>.md` (une ou deux phrases, voir
[`changelog.d/README.md`](changelog.d/README.md)). Les regles de code, d'architecture et de
documentation sont dans le wiki : [development](docs/wiki/development.md),
[durable-rules](docs/wiki/durable-rules.md), [architecture](docs/wiki/architecture.md), et la charte
[`docs/principes.md`](docs/principes.md). Pas de doublon ici : on lie.

## Poser une question

Un [ticket "question"](https://github.com/emse-students/canari/issues/new/choose), ou un commentaire
sur la pull request. Cherche d'abord dans le [wiki](docs/wiki/index.md) (il est en anglais).
