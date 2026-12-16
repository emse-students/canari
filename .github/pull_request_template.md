## Ce qui change pour l'utilisateur

<!-- Une ou deux phrases, sans jargon. Pas d'effet visible : ecris "rien de visible". -->

## Capture (si l'interface change)

<!-- Avant / apres. Pas de vrais noms, de vrais messages ni d'identifiants : le depot est public. -->

## Comment je l'ai teste

<!-- Ce que tu as lance ou regarde toi-meme, pas seulement "la CI est verte". -->

## IA

- [ ] Ce changement a ete ecrit avec une IA, et j'ai relu le diff ligne par ligne
- [ ] Ecrit sans IA

## Avant de demander la fusion

- [ ] `changelog.d/<nom>.md` ajoute
- [ ] Un texte visible passe par Paraglide, un changement de logique change un test
- [ ] Rien de prive dans le diff (secret, adresse, vrai nom, identifiant)

**Le label `ready-to-merge` est ton geste** : pose-le quand tu es satisfait, une fois la pull request
sortie du brouillon. Il faut aussi l'approbation d'un mainteneur sur le dernier commit (statut
"Maintainer approval") ; GitHub fusionne alors tout seul quand `CI passed` est vert. Retire le label
pour annuler. Il reste valable si tu pousses encore : retire-le avant de retoucher.
