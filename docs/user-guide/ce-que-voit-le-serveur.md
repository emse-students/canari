# Ce que voit le serveur

Cette page est pour celles et ceux qui se demandent ce que Canari peut lire de ce que tu y mets.
Rien ici ne demande une action de ta part : tu peux ne jamais la lire et utiliser Canari comme
d'habitude.

Le **serveur**, c'est l'ordinateur de l'association Rootz qui fait circuler et conserve les
données de l'application. **Chiffré de bout en bout** veut dire que seules les personnes de la
conversation détiennent la clé : le serveur transporte un texte qu'il ne peut pas ouvrir. Quand la
clé est gardée par le serveur, il peut ouvrir la donnée : on le dit alors clairement, sans parler de
chiffrement.

## Ce que le serveur ne peut pas lire

- **Tes messages** : les discussions privées, les groupes et les salons des communautés. Ils sont
  chiffrés de bout en bout.
- **Les photos, vidéos, fichiers et messages vocaux envoyés dans une conversation.** Ton appareil
  les ferme à clé avant l'envoi, et la clé voyage dans le message, qui lui-même est chiffré.
- **La photo d'un groupe**, mise avec une appli à jour (à partir de la version 1.12.6) : elle est
  fermée à clé de la même façon, et seuls les membres du groupe peuvent l'ouvrir. Elle part avec le
  compte de la personne qui l'a mise (le groupe reprend alors ses initiales, et n'importe quel membre
  peut en mettre une autre). Une photo mise avec une appli plus ancienne reste lisible par le serveur :
  la remettre avec une appli à jour la ferme à clé. Une appli plus ancienne affiche les initiales à la
  place d'une photo fermée à clé.
- **Tes appels audio et vidéo** : le son et l'image sont chiffrés de bout en bout entre les appareils.
- **« Mes notes »**, ta conversation avec toi-même, et ce qui s'y range pour te suivre d'un appareil à
  l'autre (par exemple tes notes d'emploi du temps).
- **Un témoignage déposé par le dispositif de signalement des violences sexistes et sexuelles** :
  seuls les référents le lisent.

## Ce que le serveur peut lire

- **Les publications** : posts, commentaires, réactions, sondages, CanaReels et directs. Ils sont
  faits pour être vus par un public choisi, et le serveur les sert à ce public.
- **Les directs, y compris leur chat** : la clé du direct est gardée par le serveur, qui peut donc
  les lire. Il ne s'en sert que pour vérifier un message du chat qui a été signalé.
- **Les réponses aux formulaires** : les personnes qui gèrent le formulaire les lisent, et le serveur
  aussi.
- **Les documents des associations et leur bloc-notes partagé.** Ils sont brouillés avant l'envoi,
  mais la clé est gardée par le serveur : il n'est pas aveugle. C'est voulu, pour que les
  responsables d'une asso gardent l'accès quand leur équipe change.
- **Le lien de ton emploi du temps**, sous une clé que garde le serveur : il ne le lit que quand tu
  ouvres l'emploi du temps. La clé privée de paiement qu'une association confie à Canari pour
  Lydia est dans le même cas.
- **La photo d'une communauté**, pour l'instant.
- **Les noms des communautés et des salons**, pour l'instant. Ils sont en cours de passage vers une
  forme que le serveur ne peut plus lire ; en attendant, il en garde une copie lisible.

## Ce que le serveur voit toujours, même d'une conversation chiffrée

- Qui a un compte : nom, prénom, promo et formation, puisque l'annuaire en a besoin.
- La **liste des membres** de chaque groupe de discussion : c'est ce qui permet d'acheminer les
  messages. Le serveur ne voit plus le nom d'un groupe : il est dans le groupe lui-même, et ton
  téléphone écrit le titre de la notification.
- **Quand** un message est envoyé, **par quel appareil**, et sa **taille**. Les messages envoyés
  par une appli à jour (à partir de la version 1.12.6) ont une taille arrondie par paliers de 256
  octets : un « j'aime » et un texte court se ressemblent. Ceux d'une appli plus ancienne gardent
  leur taille exacte.
- Pour un appel : qui appelle qui, à quelle heure et pour combien de temps, mais jamais ce qui s'y
  dit.
- Ton **adresse IP**, comme tout site : le serveur et le service d'appel la voient, et elle sert à
  mettre en relation les deux appareils d'un appel.
- **Qu'une réaction a été faite**, dans une conversation privée : le serveur sait qui a réagi au
  message de qui, pour réveiller le téléphone de l'auteur, mais **jamais l'émoji**, qui voyage chiffré
  dans le message. Google et Apple ne reçoivent qu'un numéro d'enveloppe, sans nom ni émoji. Dans un
  salon, la notification d'une réaction ne porte pas l'émoji non plus.
- Quand tu **ouvres un lien**, l'adresse peut être envoyée à Google Safe Browsing pour vérifier
  qu'elle n'est pas dangereuse.
- Une adresse web partagée dans une conversation, **si** un aperçu de lien est demandé : le serveur
  va la chercher pour l'afficher.

## Pourquoi le reste reste visible

Le serveur voit l'annuaire, qui est dans quel groupe, les horaires, les publications, les
formulaires, les directs et les documents des associations. Ce n'est pas un oubli : le cacher
casserait ce que tu attends de Canari. La modération a besoin de lire ce qui est signalé, les
paiements des associations ont besoin de leurs clés, et la récupération d'un compte ou d'un document
quand une équipe change a besoin que le serveur ne soit pas aveugle. Chaque fois qu'une donnée peut
devenir illisible pour lui sans rien casser, Canari le fait : c'est ce qui a été fait pour les
messages, les réactions et les noms.

## Pour aller plus loin

La politique de confidentialité (`/legal/privacy`) est le texte de référence, avec les durées de
conservation, et dit aussi par quels prestataires (Google, Apple) passent les notifications. Le code de Canari est public : les personnes qui veulent vérifier peuvent le lire.
