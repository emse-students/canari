# De la modification à l'utilisateur

Deux gestes humains, et entre les deux tout est automatique.

## Geste un : proposer un changement

1. On travaille sur une branche, puis on ouvre une *pull request* en **brouillon** : tant qu'elle l'est, rien ne se fusionne.
2. La CI lance les tests et les contrôles de sécurité. Un seul contrôle est obligatoire : `CI passed`.
3. Quand l'auteur est satisfait, il passe la PR en "prête" et pose le label `ready-to-merge` : c'est son geste, il dit "je suis satisfait".
4. Un mainteneur **relit et approuve le dernier commit** (une poussée après l'approbation en redemande une, le label reste). Aucune modification de contributeur ne fusionne sans. Les modifications du propriétaire du dépôt et de Dependabot s'arment seules, sans label ni approbation.
5. Label, approbation sur le dernier commit et `CI passed` vert : GitHub fusionne tout seul et la branche disparaît. **Fusionner ne déploie rien.** Une PR venue d'un *fork* est relue puis fusionnée par un mainteneur lui-même.

Le détail pratique est dans [CONTRIBUTING.md](../../../CONTRIBUTING.md).

## Geste deux : publier une version

| Type | Nom | Où ça arrive |
| --- | --- | --- |
| pré-version | `vX.Y.Z-alpha.N` | le site de test (dev) et les testeurs des magasins |
| stable | `vX.Y.Z` | la production et les deux magasins (Google Play, App Store) |

Une stable republie **la dernière pré-version** de son numéro, déjà essayée sur le site de test.
`release.yml` contrôle neuf conditions (CI verte sur ce commit, pré-version passée, texte de nouveautés
présent, aucune lecture en attente...) et refuse sinon. Les messages de refus disent quoi faire.

## Si ça tourne mal

On revient à la dernière version saine en republiant son étiquette : la production se déploie
toujours à partir d'une étiquette. Attention : un retour en arrière n'annule pas une migration de
base de données déjà appliquée.

Références : [cicd](../../wiki/cicd.md), [workflow de développement](../workflow-developpement.md)
(gestes de l'administrateur), [passation](../passation.md).
