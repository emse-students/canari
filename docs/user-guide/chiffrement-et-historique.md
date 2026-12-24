# Comprendre le chiffrement de tes messages

> Pour toute personne qui utilise Canari, sans connaissance technique. Ce guide explique ce qui est
> protégé, contre qui, et - aussi clairement - ce qui ne l'est pas. Il se lit d'une traite.

## L'idée en une minute

Tes messages sont **fermés à clé avant de quitter ton appareil**, et ils ne sont **rouverts que sur
les appareils des personnes de la conversation**. Le serveur de Canari transporte et garde des
messages fermés : il n'a pas la clé pour les lire.

Cette protection a un prix, que ce guide explique : **puisque le serveur ne peut pas lire tes
messages, il ne peut pas non plus les "récupérer" pour toi**. La clé vit sur tes appareils, et c'est
pour cela que certaines situations (nouveau téléphone, PIN oublié) demandent un peu de patience, ou
un sacrifice.

## Deux mécanismes, selon l'endroit où tu écris

Canari protège les messages de deux façons, adaptées à deux usages.

| Où | Mécanisme | En mots simples |
| --- | --- | --- |
| Discussions privées et groupes | **MLS** | Chaque conversation a sa propre clé, partagée uniquement par ses participants |
| Salons des communautés | **Graine** | Chaque personne qui écrit dans un salon a sa "graine", une clé de départ qu'elle remet aux autres membres |

Dans l'application, l'écran d'une communauté l'annonce : "Chiffrement E2E actif" ("E2E" veut dire "de
bout en bout" : seuls les deux bouts, toi et tes interlocuteurs, détiennent les clés).

## Ce que le serveur voit, et ce qu'il ne voit pas

**Il ne peut pas lire** : le texte de tes messages, ni le contenu de tes fichiers et photos, qui sont
fermés à clé avant l'envoi.

**Il voit quand même** :

- que tu as un compte, et dans quelles conversations et communautés tu êtes ;
- qui parle à qui, à quel moment, et la taille approximative de ce qui est envoyé ;
- la liste des membres : c'est le serveur qui décide qui fait partie d'une communauté.

C'est l'équivalent de voir l'enveloppe, son poids et l'heure du dépôt, sans pouvoir l'ouvrir.

## Pourquoi un nouveau téléphone attend parfois son historique

Prenons Léa, qui change de téléphone et se connecte à Canari.

1. Son nouveau téléphone **n'a aucune clé** : elle ne peut rien lire de ce qui a été écrit avant.
2. Le serveur ne peut pas lui donner les anciens messages "en clair" : il ne les a jamais lus.
3. Les anciens messages doivent donc lui être **renvoyés par un autre appareil qui les possède** : son
   ancien téléphone, ou celui d'un participant de la conversation, **à condition qu'il soit connecté
   à ce moment-là**.

C'est pourquoi tu peux voir "Réception des messages en attente…" ou, en remontant une
conversation, "Recherche de messages plus anciens…". Si personne ne peut répondre sur le moment,
l'application affiche : "Aucun appareil n'est connecté pour fournir les messages plus anciens.
Réessaie plus tard." Ce n'est pas une panne : il faut qu'un appareil détenant ces messages se
connecte. Ouvrir Canari quelques minutes sur ton ancien téléphone aide souvent.

Le serveur ne garde pas pour autant un exemplaire lisible de tout : **les appareils sont les archives
de tes discussions privées**.

## Les communautés : la "graine" et l'historique

Dans un salon de communauté, c'est un peu différent, parce que les messages y sont conservés sur le
serveur (toujours fermés à clé) et qu'il serait absurde d'obliger quelqu'un à les rejouer un par un.

- Chaque membre qui écrit a une **graine** : une clé de départ dont découlent les clés de tous ses
  messages.
- Quand tu rejoins la communauté, les membres te remettent les graines nécessaires, **selon le
  réglage "Historique pour les nouveaux membres"** :
  - "Partagé - les nouveaux membres lisent le passé" ;
  - "À partir de l'arrivée - rien de plus ancien" : les messages d'avant ton arrivée "resteront
    illisibles pour lui, définitivement" (c'est le texte de l'écran, qui parle du nouveau membre).
- Si ton appareil découvre un message dont il lui manque la graine, il **la réclame** à la personne
  qui l'a écrite, ou à un membre en ligne. Le message apparaît dès que la graine arrive. Si personne
  n'est connecté, la demande attend.

**Deux choses à savoir, honnêtement :**

- Ce réglage d'historique est **appliqué par les membres, pas par le serveur** (l'écran le dit : "le
  serveur ne détient aucune clé"). Il est fiable entre personnes honnêtes, mais il ne peut pas
  empêcher une personne malveillante qui a déjà les clés de les redonner.
- Avec le mode "Partagé", **un lien d'invitation qui fuite donne aussi accès au passé**. C'est
  pourquoi l'écran conseille de garder le lien "limité dans le temps et en nombre d'usages".

Et la règle générale, vraie pour toute messagerie : "pouvoir relire le passé" et "le passé devient
illisible pour toujours" ne peuvent pas être vrais en même temps.

## Salons publics, salons privés

- **Tous les membres d'une communauté** détiennent les clés des salons publics de cette communauté.
  C'est voulu : le public d'un salon public, c'est la communauté.
- Un **salon privé** a son propre groupe de clés, limité à ses membres. Les clés ne sont tout
  simplement jamais remises aux autres.
- Un administrateur n'a pas de passe-droit invisible : pour entrer dans un salon privé, il doit le
  **rejoindre**, et il apparaît alors dans la liste des membres. Il lit alors le passé du salon,
  comme n'importe quel membre invité.

## À quoi sert le PIN

Au premier lancement, Canari te demande de "Choisir un PIN de chiffrement". **Le PIN protège les
clés et les messages enregistrés sur ton appareil**. Pour reprendre l'application : "Entre ton
PIN pour déverrouiller tes messages."

Ce qu'il faut retenir, et l'écran le dit aussi :

- Le PIN n'est **"jamais stocké sur nos serveurs"**. Personne ne peut te le redonner, pas même
  l'équipe de Canari. **Note-le.**
- Si tu l'oublies, la seule issue est "Réinitialiser mon PIN". Cela "conserve ton compte, tes
  publications et la communauté, mais efface définitivement l'historique de tes messages chiffrés".
  Tu êtes ensuite ré-invité à tes conversations.
- Si tu changes ton PIN sur un appareil, tes **autres appareils devront se reconnecter** avec le
  nouveau PIN. Sur un autre appareil, l'écran propose alors "Mon PIN a changé sur un autre appareil
  → Récupérer mes messages" : tu saisis l'ancien PIN de cet appareil puis le nouveau, et rien
  n'est perdu.
- L'option "Rester connecté sur cet appareil" garde une copie chiffrée de la clé pour ne pas
  ressaisir le PIN : **à réserver à un appareil personnel**.

## "Un appareil est révoqué" : ce que cela veut dire

Chaque téléphone, tablette ou navigateur connecté à ton compte est un **appareil**. Tu les vois
dans le profil, sous "Gestion des appareils" ("Chaque ligne est un appareil relié à ton compte").

Quand tu choisis "Supprimer l'appareil" (on dit aussi **révoquer** un appareil) :

- il est **déconnecté** de ton compte ;
- il **ne peut plus déchiffrer tes conversations** ;
- ses messages en attente sont perdus ;
- s'il se reconnecte un jour, **il repart de zéro**, comme un téléphone neuf.

Garde-fous : Canari refuse de supprimer ton **dernier** appareil (tu perdrais l'accès à tes
conversations chiffrées), et ton compte a une limite du nombre d'appareils : au-delà, il faut en
supprimer un inutilisé avant d'en enregistrer un nouveau.

## Tu perds ou on te vole un téléphone

1. Depuis un autre appareil (ou le site web), ouvre "Gestion des appareils" et **supprime l'appareil
   perdu**. Il est coupé de ton compte. Si une ligne "connexion" que tu ne reconnais pas
   apparaît, supprime-la aussi.
2. Ce que le voleur pourrait lire, c'est ce qui est **déjà enregistré sur le téléphone**, et la
   protection de cela est le **PIN** (et la biométrie, si tu l'as activée). Un PIN trop évident
   affaiblit cette protection ; "Rester connecté" la rend plus dépendante du verrouillage de
   l'écran du téléphone.
3. Si tu avais un seul appareil et l'as perdu, tes anciens messages ne peuvent pas être
   reconstitués par le serveur. Une nouvelle connexion repart de zéro pour ce qui n'existe plus
   ailleurs.

## Quand tu quittes une conversation ou une communauté

Les écrans demandent confirmation : "Quitter la communauté", "Quitter le canal", "Quitter ce
groupe ?". Concrètement :

- **Tu gardes ce que tu pouvais déjà lire**. Une clé que tu as reçue ne peut pas être
  "reprise" à distance.
- **Tu ne reçois rien de ce qui est dit après ton départ** : tes accès sont coupés tout de
  suite, et les membres restants passent à de nouvelles clés dont te ne faites plus partie.
- Si tu reviens plus tard, tu êtes de nouveau un nouveau membre, et l'historique que tu
  retrouve dépend du réglage de la communauté.

## Combien de temps les messages de salon sont-ils gardés

Les messages des salons de communauté sont supprimés du serveur après **un an**. Les messages
**épinglés** ne sont pas concernés.

## Ce qu'il faut retenir

- Le serveur **ne lit pas** tes messages, mais **voit qui parle à qui, quand, et combien**.
- Un nouvel appareil récupère l'historique **auprès d'autres appareils connectés** : prévois un peu
  d'attente, et aie un appareil en ligne si possible.
- Le **PIN** ne peut pas être retrouvé : note-le.
- Dans une communauté, **toute personne qui a les clés peut lire le passé qu'elles couvrent** :
  invite avec soin.
- Supprimer un appareil le coupe immédiatement ; quitter une conversation te coupe de la suite,
  pas du passé que tu avais déjà reçu.
