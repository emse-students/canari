# Les permissions d'une association

> Qui peut faire quoi dans une association, et comment le regler.
> Pour le reste de la gestion, voir le [guide responsable d'association](responsable-association.md).

Dans Canari, un membre d'association n'a pas un "role" avec des droits predefinis. Il a une **liste
de droits que vous cochez un par un**. Le libelle affiche a cote de son nom ("Presidente",
"Tresorier", "Membre") est purement decoratif : il ne donne aucun droit. Seules les cases cochees
comptent.

---

## 1. Les treize droits

| Droit (case a cocher) | Ce qu'il permet |
|---|---|
| **Publier au nom de l'asso** | Publier dans le fil d'actualites sous le nom de l'association au lieu du sien, et modifier ou supprimer les publications faites en son nom |
| **Proposer des evenements** | Deposer un evenement dans l'agenda (il part en validation au BDE), puis le modifier ou le supprimer. Recoit les notifications de validation ou de refus |
| **Gerer les membres** | Ajouter, retirer, renommer et reordonner les membres, **cocher leurs droits**, gerer les tags, les cotisants et les paliers de cotisation, exporter la liste, archiver l'association |
| **Modifier le profil** | Changer le nom, la description, la presentation, le logo, la couleur, la categorie et l'adresse de contact de l'association (pour une liste : sa promo et son second theme ; son association parente se choisit a la creation et seul l'administrateur de la plateforme la change). Depuis le 2 novembre 2026, ce droit est separe de *Gerer les membres* ; tous ceux qui avaient *Gerer les membres* l'ont recu |
| **Gerer les documents** | Acceder au coffre de documents prives de l'association, y deposer et y supprimer des fichiers, ecrire les notes internes |
| **Gerer les formulaires** | Creer, modifier et supprimer les formulaires, et lire les reponses recues |
| **Gerer la boutique et les cotisations** | La boutique, les achats et leurs exports, la delegation de paiement vers une association parente, les reglages de cotisation |
| **Gerer les partenariats** | Creer et modifier les cartes de partenariat, leurs codes et leurs icones, voir qui a reclame un code |
| **Gerer les reservations** | Creer, modifier et supprimer les espaces reservables (salles, creneaux) et gerer leurs reservations |
| **Gerer le compte bancaire** | Relier le compte Lydia de l'association et renseigner sa cle privee. **C'est le droit le plus sensible : il decide ou part l'argent** |
| **Valider les evenements** | *BDE uniquement.* Valider, modifier ou supprimer les evenements de **toutes** les associations, et deposer un evenement deja valide |
| **Gerer les associations** | *BDE uniquement.* Creer **et supprimer** une association, et administrer **n'importe quelle** association sans en etre membre (voir section 3) |
| **Moderer** | *BDE uniquement.* Traiter les signalements, supprimer des contenus, rendre un utilisateur muet |

Les trois derniers droits n'ont **aucun effet** en dehors d'une association marquee BDE : les cocher
ailleurs ne fait rien. C'est pourquoi ils n'apparaissent pas dans la liste si votre association n'est
pas le BDE.

---

## 2. Cocher les droits d'un membre

1. Sur la fiche de votre association, cliquez sur **"Gerer"** (visible si vous avez le droit
   *Gerer les membres*).
2. Ouvrez l'onglet **Membres**.
3. Sur la ligne du membre, cliquez sur le bouton qui affiche le nombre de droits.
4. Cochez ou decochez. **Chaque clic est enregistre immediatement** : il n'y a pas de bouton
   "Enregistrer".

Le champ texte a cote sert a changer le libelle du role ("Tresoriere"). Il ne change aucun droit.

Trois garde-fous :

- Vous ne pouvez **accorder ni retirer** que les droits que vous possedez vous-meme : une case que
  vous n'avez pas n'est pas affichee (elle est masquee, pas grisee). Pour la meme raison, vous ne pouvez pas retirer de l'association un
  membre qui a un droit que vous n'avez pas. Seuls l'administrateur de la plateforme et le BDE
  (section 3) echappent a cette limite.
- **Tout membre peut quitter l'association lui-meme**, sans rien demander a personne : bouton
  **"Quitter"** sur la page de l'association. Seule exception : le **dernier** membre qui possede
  *Gerer les membres* ne peut pas partir, l'application lui demande de donner d'abord ce droit a un
  autre membre.
- Vous ne pouvez pas retirer *Gerer les membres* au **dernier** membre qui le possede : l'association
  se retrouverait sans personne pour gerer ses membres. Nommez d'abord son remplacant.
- A l'ajout d'un membre, le bouton **"Administrateur"** coche d'un coup tous les droits non-BDE,
  gestion du compte bancaire incluse. Si ce n'est pas ce que vous voulez, ajoutez la personne en simple membre
  puis cochez ses droits un par un.

---

## 3. Les deux niveaux au-dessus de vous

Deux categories d'utilisateurs peuvent agir sur votre association sans y avoir de droits coches :

**L'administrateur de la plateforme** possede **tous** les droits sur **toutes** les associations,
qu'il en soit membre ou non. C'est le seul a pouvoir marquer une association comme BDE ou changer
son quota de documents.

**Un membre du BDE ayant le droit *Gerer les associations*** peut administrer n'importe quelle
association : membres, documents, formulaires, boutique. Deux exceptions, volontaires :

- il ne peut **pas** toucher a **Gerer le compte bancaire** : le compte bancaire reste entre vos mains
  et celles de l'administrateur de la plateforme ;
- il ne peut **pas** publier au nom de votre association : parler en votre nom n'est pas administrer.

Ces deux droits ne lui viennent pas de son role au BDE. Il peut en revanche **nommer un membre**
(lui-meme compris, s'il preside aussi votre association) avec ces droits : c'est alors la ligne de
membre qui les porte, et chaque attribution de ce genre est journalisee.

Une **institution** (l'Ecole, la ME...) gere ses membres elle-meme, comme une association : ceux de
ses membres qui ont *Gerer les membres* ajoutent, modifient et retirent les autres, avec les memes
regles (on ne donne que les droits qu'on a soi-meme, et le dernier a pouvoir gerer les membres doit
passer la main avant de partir). Le premier gestionnaire est nomme par l'administrateur de la
plateforme. Deux choses restent a l'administrateur de la plateforme seul : les droits reserves aux BDE
(moderer, valider l'agenda, gerer les associations), qu'un gestionnaire ne peut ni donner, ni retirer,
ni enlever avec la personne qui les a, et l'archivage de l'institution. Aucun BDE ne gere une institution : il ne peut ni l'administrer,
ni l'archiver, ni toucher a ses membres ou a son profil. En revanche l'agenda reste celui du BDE : un
evenement d'une institution est valide par le BDE des formations qu'il vise (ou par l'administrateur
de la plateforme), comme n'importe quel autre evenement.

**Attention avant de donner *Gerer les membres*** (institution comme association) : si vous le
donnez a quelqu'un avec tous les droits que vous avez vous-meme, c'est une passation complete. Cette
personne peut alors modifier vos droits ou vous retirer, et vous ne pourrez pas revenir en arriere
seul. Ne donnez que les droits dont elle a besoin. Un droit reserve aux BDE, sur une institution, ne
se rend qu'en quittant l'institution ou en demandant a l'administrateur de la plateforme.

Depuis le 10 septembre 2026, il peut aussi **supprimer** une association, comme il pouvait deja en
creer une. Archiver et supprimer ne sont pas la meme chose et se trouvent dans le meme encadre
"Danger" de la page de modification :

- **Archiver** retire l'association des listes et se defait. Toute personne ayant *Gerer les
  membres* peut le faire, y compris vos propres responsables.
- **Supprimer** efface l'association, ses membres et son agenda, et **rien ne les ramene**. Reserve
  a l'administrateur de la plateforme et au BDE *Gerer les associations*.

---

## 4. Ce que les onglets de gestion demandent

L'onglet n'apparait que si vous avez le droit correspondant.

| Onglet | Droit necessaire |
|---|---|
| **Profil** | visible par tous les membres ; modifiable avec *Modifier le profil* |
| **Membres** | Gerer les membres |
| **Documents** | Gerer les documents |
| **Formulaires** | Gerer les formulaires |
| **Achats**, **Delegation** | Gerer la boutique et les cotisations |
| **Cotisations** | Gerer les membres (les cotisants) **ou** Gerer la boutique et les cotisations (les reglages) |
| **Paiements** | Gerer le compte bancaire **ou** Gerer la boutique et les cotisations |
| **Partenariats** | Gerer les partenariats |
| **Reservations** | Gerer les reservations |
| **Danger** | Gerer les membres (archiver) ; la suppression reste a l'administrateur de la plateforme et au BDE *Gerer les associations* |

Les droits *Publier au nom de l'asso* et *Proposer des evenements* ne correspondent a aucun onglet :
ils agissent dans le fil d'actualites et dans l'agenda.

Une publication faite au nom de l'association appartient a l'association, pas a la personne qui l'a
redigee : **toute personne ayant *Publier au nom de l'asso* peut la modifier ou la supprimer**, et
une personne a qui ce droit est retire ne peut plus toucher a ce qu'elle avait publie. C'est
volontaire : le nom affiche est celui de l'asso, donc c'est l'asso qui en repond.

A noter : un membre du BDE qui administre les autres associations (*Gerer les associations*)
n'herite PAS de ce droit-la. Parler au nom d'une asso n'est pas l'administrer.

Le droit *Moderer* du BDE, lui, porte sur tout le fil : qui le detient peut modifier, supprimer et
epingler n'importe quelle publication, en plus de traiter les signalements et les mutes. C'est le
seul droit qui donne l'epingle.

Ou le trouver : *Tableau de bord* -> *Administration* -> onglet *Moderation* -> *Publications
signalees*. On y trouve trois onglets : les signalements a traiter, les publications masquees (a
restaurer ou supprimer) et les personnes en sourdine.

---

## 5. Ne pas confondre avec les roles d'un channel

Les **channels** de messagerie ont leur propre systeme, sans rapport avec celui-ci : Membre,
Moderateur, Administrateur. Un droit d'association ne donne rien dans un channel, et
reciproquement. Voir le [guide membre](membre.md) pour les channels.

---

## Questions frequentes

**J'ai coche un droit et la personne ne voit toujours rien.**
Elle doit recharger la page : ses droits sont lus au chargement.

**Pourquoi ne vois-je pas les cases a cocher des autres membres ?**
Il faut le droit *Gerer les membres*. Sans lui, l'application ne recoit meme pas la liste des droits
des autres - elle ne peut donc pas la deviner, et le bouton reste desactive.

**Puis-je creer un nouveau droit ?**
Non, la liste des onze droits est fixee dans le code. Si un besoin n'est couvert par aucun,
signalez-le : c'est une evolution, pas un reglage.
