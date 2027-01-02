# Ce que voit le serveur

Cette page est pour celles et ceux qui se demandent ce que Canari peut lire de ce que tu y mets.
Rien ici ne demande une action de ta part : tu peux ne jamais la lire et utiliser Canari comme
d'habitude.

Le **serveur**, c'est l'ordinateur de l'association Rootz qui fait circuler et conserve les
données de l'application. **Chiffré de bout en bout** veut dire que seules les personnes de la
conversation détiennent la clé : le serveur transporte un texte qu'il ne peut pas ouvrir. Quand la
clé est gardée par le serveur, il peut ouvrir la donnée : on le dit alors clairement, sans parler de
chiffrement.

L'application installée (Android, iPhone, ordinateur) et le site web envoient les mêmes choses au
serveur, à une exception près, les mails de l'École (plus bas). Sur le site web, le code de la page
vient du serveur à chaque visite : l'application installée est la plus sûre.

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
- **Tes mails de l'École**, lus dans l'onglet Mail. Avec l'application installée, ton appareil parle
  directement au serveur mail de l'École : Canari ne voit pas cette connexion. Sur le site web, le
  serveur de Canari relaie des octets chiffrés qu'il ne peut pas lire ; il en voit l'heure, la durée
  et le volume.
- **Un témoignage déposé par le dispositif de signalement des violences sexistes et sexuelles** :
  seuls les référents le lisent. Aucun dispositif n'est ouvert pour l'instant.

## Ce que le serveur peut lire

- **Les publications** : posts, commentaires, réactions, sondages, CanaReels et directs. Ils sont
  faits pour être vus par un public choisi, et le serveur les sert à ce public. Une publication ou un
  commentaire anonyme l'est pour les lecteurs : le serveur sait quel compte l'a écrit.
- **Les directs, y compris leur chat** : la clé du direct est gardée par le serveur, qui peut donc
  les lire. Il ne s'en sert que pour vérifier un message du chat qui a été signalé.
- **Les réponses aux formulaires** : les personnes qui gèrent le formulaire les lisent, et le serveur
  aussi. Sur un formulaire anonyme, ce qu'il garde ne relie aucune réponse à un compte : il note au
  plus, à part, qui a répondu.
- **Les documents des associations et leur bloc-notes partagé.** Ils sont brouillés avant l'envoi,
  mais la clé est gardée par le serveur : il n'est pas aveugle. C'est voulu, pour que les
  responsables d'une asso gardent l'accès quand leur équipe change.
- **Le lien de ton emploi du temps**, sous une clé que garde le serveur : il ne le lit que quand tu
  ouvres l'emploi du temps. La clé privée de paiement qu'une association confie à Canari pour
  Lydia et les numéros de téléphone de ses caissiers sont dans le même cas.
- **La photo d'une communauté**, pour l'instant.
- **Les noms des communautés et des salons** et les libellés des rôles, pour l'instant. Ils sont en
  cours de passage vers une forme que le serveur ne peut plus lire ; en attendant, il en garde une
  copie lisible.
- **Les pseudos donnés dans une communauté**, pour l'instant.

## Ce que le serveur voit toujours, même d'une conversation chiffrée

- Qui a un compte : nom, prénom, promo, formation, campus et ce qui figure sur le profil, puisque
  l'annuaire en a besoin. Et tes appareils : leur nom, leur système et la version de l'appli.
- La **liste des membres** de chaque groupe de discussion et de chaque communauté : c'est ce qui
  permet d'acheminer les messages. Dans un salon, il sait aussi jusqu'où chacun a lu. Il ne voit plus
  le nom d'un groupe : il est dans le groupe lui-même, et ton téléphone écrit le titre de la
  notification.
- **Quand** un message est envoyé, **par quel appareil**, et sa **taille**. Les messages envoyés
  par une appli à jour (à partir de la version 1.12.6) ont une taille arrondie par paliers de 256
  octets : un « j'aime » et un texte court se ressemblent. Ceux d'une appli plus ancienne gardent
  leur taille exacte.
- **Quand tes appareils sont connectés**, pour afficher qui est en ligne.
- Dans un salon, **qui un message mentionne** : ton appli le lui indique.
- Pour un appel : qui appelle qui, à quelle heure et pour combien de temps, mais jamais ce qui s'y
  dit.
- Ton **adresse IP**, comme tout site : le serveur et le service d'appel la voient, et elle sert à
  mettre en relation les deux appareils d'un appel. Une fois l'appel décroché, ton correspondant
  peut aussi la connaître.
- **Qu'une réaction a été faite dans une conversation ou un salon** : le serveur sait qui a réagi au
  message de qui, pour réveiller le téléphone de l'auteur. Avec une appli à jour (à partir de la
  version 1.12.6), il ne reçoit **jamais l'émoji** de ces réactions, qui voyage chiffré ; une appli
  plus ancienne le lui envoie encore, et il n'en fait rien. Les réactions aux publications, aux
  commentaires et aux directs, elles, il les lit.
- Une **valeur de vérification de ton code PIN**, calculée par ton appareil, pour reconnaître le bon
  PIN sur un nouvel appareil. Le PIN lui-même ne lui est pas envoyé.
- Quand tu **ouvres un lien**, ton appareil n'envoie, pour vérifier qu'il n'est pas dangereux, que
  les quatre premiers octets d'une empreinte de l'adresse, relayés à Google Safe Browsing : ni le
  serveur ni Google ne reçoivent l'adresse. Une appli antérieure à la version 1.12.6 envoie encore
  l'adresse entière.
- Quand tu **écris un lien** dans un message, ton appareil demande au serveur de lire la page pour
  préparer l'aperçu : il voit alors l'adresse, même si tu n'envoies pas. L'aperçu voyage ensuite
  dans le message chiffré, et les personnes qui le lisent ne demandent rien. Les liens des
  publications, et des messages d'une appli plus ancienne, sont encore demandés au serveur à
  l'affichage.
- Tes **recherches de GIF**, qui passent par lui avant d'aller chez KLIPY, sans ton identité.
- Dans l'onglet Mail, les **adresses de l'École des expéditeurs affichés**, le temps de répondre
  lesquels sont membres et ont une photo, sans les conserver ; pour un expéditeur extérieur, une
  empreinte de son adresse, pour sa photo Gravatar.

## Ce que voient Google et Apple

Les notifications passent par leurs services. Ils ne reçoivent en général qu'un signal de réveil
avec un identifiant aléatoire, sans nom ni rien de ce que tu écris : ton téléphone va chercher le
contenu auprès de Canari. Les exceptions, sans jamais de nom ni de message :

- la sonnerie d'un appel et sa fin : des identifiants techniques ;
- la vérification des nouveaux mails d'un iPhone : une notification silencieuse qui ne porte que son
  type ;
- l'activité du dispositif de signalement pour ses référents : des mots fixes et neutres ;
- sur une ancienne appli Android seulement, la demande d'accueil d'un nouvel appareil dans un
  groupe : les identifiants du groupe, du compte et de l'appareil qui demandent.

## Pourquoi le reste reste visible

Le serveur voit l'annuaire, qui est dans quel groupe, les horaires, les publications, les
formulaires, les directs et les documents des associations. Ce n'est pas un oubli : le cacher
casserait ce que tu attends de Canari. La modération a besoin de lire ce qui est signalé, les
paiements des associations ont besoin de leurs clés, et la récupération d'un compte ou d'un document
quand une équipe change a besoin que le serveur ne soit pas aveugle. Chaque fois qu'une donnée peut
devenir illisible pour lui sans rien casser, Canari le fait : c'est ce qui a été fait pour les
messages, les réactions et les noms de groupes.

## Ce qui est prévu

Rien de ce qui suit n'est en place aujourd'hui.

- Que le serveur ne lise plus les noms des communautés et des salons, ni les pseudos.
- Que la photo d'une communauté soit fermée à clé, avec une petite miniature lisible seulement pour
  les communautés inscrites dans la recherche.
- Que les mentions d'un salon soient repérées par ton appareil.
- Qu'un formulaire puisse être « scellé » : les réponses chiffrées pour ses seuls gestionnaires (sans
  paiement, places limitées ni statistiques).

## Pour aller plus loin

La politique de confidentialité (`/legal/privacy`) est le texte de référence, avec les durées de
conservation, et dit aussi par quels prestataires (Google, Apple) passent les notifications. Le code de Canari est public : les personnes qui veulent vérifier peuvent le lire.
