# Voir l'interface de Canari avec des donnees fictives

Pour regarder ou modifier l'interface sans installer les services (pas de Docker, pas de Rust).
Les messages reels ne fonctionnent pas dans ce mode : toutes les donnees sont inventees.

## Ce qu'il faut

- [bun](https://bun.sh) et git, rien d'autre.

## La commande

```sh
git clone https://github.com/emse-students/canari && cd canari/frontend
bun install
bun run demo
```

Comptez environ une minute pour la premiere construction (50 secondes mesurees sur un PC de
bureau), puis ouvrez l'adresse affichee. Au premier ecran, tapez **n'importe quel code a 6 chiffres** :
le code ne protege rien dans la demo. Cochez "Rester connecte sur cet appareil" pour ne plus le
retaper.

Pour modifier le code et voir le resultat sans reconstruire : `bun run demo:dev` (la premiere
ouverture est bien plus lente, plusieurs minutes sur Windows).

## Ce que la demo montre

Une etudiante fictive (Camille Fictif), a une date figee (lundi 14 decembre 2026, 10 h) : le fil,
les discussions et une conversation ouverte, une communaute et son salon, l'agenda, une page
d'association, les formulaires, les reglages et les jeux.

Ne sont pas couverts : le mail (il parle a un serveur de mail reel), les appels, les directs et les
paiements.

## Un ecran vide, une erreur "demo" dans la console

Si un ecran n'est pas couvert, la console du navigateur dit `[DEMO] unhandled request GET /chemin
(no demo fixture)` : l'application a demande des donnees que la demo ne connait pas. Ajoutez-les
dans `frontend/src/lib/demo/routes/` (une ligne `get('/chemin', () => ...)`, typee avec les types de
l'application) : la marche a suivre est dans le [wiki](../wiki/frontend/demo-mode.md).

## Sur une pull request

Quand une pull request change ce que l'interface dessine, la CI prend les memes ecrans (clair et
sombre, telephone et ordinateur) avant et apres, et un commentaire montre seulement ceux qui
different.
