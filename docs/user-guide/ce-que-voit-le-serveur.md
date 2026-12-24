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
- **Tes appels audio et vidéo** : le son et l'image sont chiffrés de bout en bout entre les appareils.
- **« Mes notes »**, ta conversation avec toi-même, et ce qui s'y range pour te suivre d'un appareil à
  l'autre (par exemple tes notes d'emploi du temps). L'ancien bloc-notes du profil y a été déplacé.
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
- **Ton ancien bloc-notes de profil, s'il n'a pas encore été déplacé dans « Mes notes ».** Il était
  protégé par une clé que garde le serveur. Il est déplacé tout seul quand ton appareil se connecte
  avec une version récente.
- **Le lien de ton emploi du temps**, sous une clé que garde le serveur : il ne le lit que quand tu
  ouvres l'emploi du temps. La clé privée de paiement qu'une association confie à Canari pour
  Lydia est dans le même cas.
- **Les noms des communautés et des salons**, pour l'instant. Ils sont en cours de passage vers une
  forme que le serveur ne peut plus lire ; en attendant, il en garde une copie lisible.

## Ce que le serveur voit toujours, même d'une conversation chiffrée

- Qui a un compte : nom, prénom, promo et formation, puisque l'annuaire en a besoin.
- Les **noms des groupes de discussion** et la liste de leurs membres : c'est ce qui permet
  d'acheminer les messages et d'écrire le titre d'une notification.
- **Quand** un message est envoyé, **par quel appareil**, et sa **taille**.
- Pour un appel : qui appelle qui, à quelle heure et pour combien de temps, mais jamais ce qui s'y
  dit.
- Ton **adresse IP**, comme tout site : le serveur et le service d'appel la voient, et elle sert à
  mettre en relation les deux appareils d'un appel.
- **La notification d'une réaction** reçue dans une conversation privée : la réaction elle-même est
  chiffrée, mais la notification qui part vers Google ou Apple porte l'émoji et le nom de la
  personne, en clair, en passant par le serveur.
- Quand tu **ouvres un lien**, l'adresse peut être envoyée à Google Safe Browsing pour vérifier
  qu'elle n'est pas dangereuse.
- Une adresse web partagée dans une conversation, **si** un aperçu de lien est demandé : le serveur
  va la chercher pour l'afficher.

## Pour aller plus loin

La politique de confidentialité (`/legal/privacy`) est le texte de référence, avec les durées de
conservation, et dit aussi par quels prestataires (Google, Apple) passent les notifications. Le code de Canari est public : les personnes qui veulent vérifier peuvent le lire.
