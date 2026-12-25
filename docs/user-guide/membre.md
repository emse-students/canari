# Guide membre

> Pour les etudiants et le personnel EMSE utilisant Canari au quotidien.

---

## 1. Connexion et premier lancement

### Compte ICM (etudiants et personnel EMSE)

1. Sur la page de connexion, clique sur **"Se connecter avec mon compte EMSE"**.
2. Tu es redirige vers la page Authentik de l'EMSE. Entre tes identifiants EMSE habituels.
3. A ton tout premier lancement, Canari te demande de choisir un **code PIN**.

### Compte non-ICM (externes, invites)

Ton compte est cree par un administrateur de la plateforme. Tu recois un lien d'invitation
par email. Suis le lien pour definir ton mot de passe, puis connecte-toi via le bouton
**"Se connecter"** de la page de connexion.

### Le code PIN

Le PIN protege tes messages localement sur ton appareil. Il est utilise pour chiffrer ton
historique de messages stocke sur l'appareil - il n'est jamais transmis au serveur.

> **Important** : si tu perds ton PIN et ta session expire, tu ne pourras plus lire
> tes anciens messages sur cet appareil. Tes futurs messages resteront accessibles apres
> reconnexion. Choisis un PIN que tu ne risques pas d'oublier.

---

## 2. Messagerie

### Demarrer une conversation

1. Depuis la page **Chat**, clique sur l'icone "+" (ou "Nouvelle conversation").
2. Recherche un utilisateur par nom ou identifiant.
3. La conversation s'ouvre. Ecris ton message et appuie sur Envoi.

Les messages sont **chiffres de bout en bout** : seuls toi et ton interlocuteur pouvez les lire.
Le serveur ne voit que des donnees chiffrees.

### Creer un groupe

1. Clique sur "+" -> **"Nouveau groupe"**.
2. Donne un nom au groupe et ajoute des participants.
3. Les messages du groupe sont egalement chiffres de bout en bout.

### Fonctionnalites de base

| Action | Comment faire |
|---|---|
| Envoyer un fichier ou une image | Clique sur le trombone dans le compositeur |
| Reagir a un message | Appui long sur le message (mobile) ou survole (desktop) -> emoji |
| Repondre a un message | Appui long -> "Repondre" (ou fleche de reponse) |
| Modifier un message envoye | Appui long -> "Modifier" |
| Supprimer un message | Appui long -> "Supprimer" (le message disparait pour tous) |
| Mettre un mot en forme | Tape les signes autour du mot, sans espace : `*gras*`, `_italique_`, `~barre~`, `` `code` ``. Les autres voient la mise en forme dans la bulle (une ancienne version de l'app verrait les signes) |
| Rechercher dans une conversation | Icone loupe dans l'en-tete de la conversation |

### Multi-appareils

Quand tu te connectes sur un nouvel appareil, tu recois les **messages futurs** mais
pas l'historique anterieur - c'est une propriete de securite du protocole (forward secrecy).
Chaque appareil est enregistre independamment.

---

## 3. Communautes (workspaces et channels)

Une communaute (un **workspace**) est un groupe autonome : n'importe qui peut en creer une,
pour une association comme pour une promo, un projet ou un cercle d'amis. Elle n'est rattachee a
aucune association. A l'interieur, des **channels** permettent d'echanger par thematique (general,
evenements, projets...).

### Rejoindre une communaute

Tu peux etre ajoute a une communaute par l'un de ses administrateurs, ou y acceder
via un lien d'invitation.

### Naviguer dans les channels

- La barre laterale gauche liste tes workspaces et leurs channels.
- Clique sur un channel pour l'ouvrir.
- Les channels publics sont visibles par tous les membres du workspace.
  Les channels prives requierent une invitation d'un administrateur de la communaute.

---

## 4. Fil d'actualites

### Consulter les publications

La page **Posts** affiche les actualites de toutes les associations. Trois onglets sont
disponibles :

| Onglet | Contenu |
|---|---|
| Tout | Toutes les publications |
| Suivis | Publications des associations que tu suis |
| Par association/categorie | Filtrer par association ou categorie |

Faites defiler pour charger plus de publications (chargement automatique).

### Interagir avec une publication

- **Reaction** : clique sur un emoji pour reagir.
- **Commentaire** : clique sur "Commenter" et ecris ta reponse.
- **Signalement** : clique sur "..." -> "Signaler" si le contenu est inapproprie.

---

## 5. Associations et annuaire

### Trouver une association

Depuis la page **Associations**, parcours l'annuaire ou utilise la barre de recherche.
Clique sur une association pour voir sa fiche : description, membres, evenements, documents.

### Suivre une association

Sur la fiche d'une association, clique sur **"Suivre"**. Ses publications apparaitront dans
ton onglet "Suivis" du fil d'actualites.

### Cotiser a une association

"Cotiser", c'est payer ton adhesion (cotisation) a une association pour une periode donnee.
Une fois cotisant, tu peux beneficier de tarifs reduits et acceder a des produits reserves
aux membres.

**Comment cotiser :**

1. Ouvre la page **Boutique** (`/shop`).
2. Repere le produit de type **"Cotisation"** de l'association qui t'interesse.
3. Clique pour payer : tu es redirige vers la page de paiement Lydia ("Paiement Canari").
4. Apres le paiement, ton statut de cotisant est enregistre automatiquement.

Voir aussi [les cotisations expliquees](cotisations.md).

Une cotisation peut etre **a vie** (payee une seule fois) ou **annuelle** (a renouveler chaque
annee scolaire ; elle expire le 31 aout). Le type est indique par l'association.

**Si tu payes sur place :** un responsable de l'association peut enregistrer ta cotisation
manuellement apres avoir recu ton paiement. Tu n'as alors rien a faire dans la Boutique.

**Les avantages cotisant :**

- Certains produits de la Boutique sont **reserves aux cotisants** (indiques par un badge) ou
  proposes a un **prix reduit** : le tarif membre s'applique automatiquement.
- Sur les **formulaires payants**, le tarif reduit membre est applique automatiquement si ta
  cotisation est active, sans code ni coupon.

---

## 6. Formulaires

Les associations proposent des formulaires en ligne pour les inscriptions, adhesions, etc.

1. Clique sur le lien du formulaire (depuis un post ou depuis la fiche de l'association).
2. Remplis les champs.
3. Si le formulaire necessite un paiement :
   - **Paiement en ligne** : tu seras redirige vers la page de paiement Lydia ("Paiement Canari").
   - **Paiement sur place** : ton inscription est enregistree en attente. Un responsable
     la validera apres avoir recu ton paiement.

---

## 7. Calendrier

La page **Calendrier** affiche les evenements a venir de toutes les associations.

- Filtre par association pour n'afficher que ses evenements.
- Clique sur un evenement pour voir les details.
- Clique sur **"Exporter"** pour telecharger un fichier `.ics` compatible avec
  Google Calendar, Apple Calendar, Outlook, etc.

---

## 8. Notifications

- Sur **mobile**, tu recois des notifications push pour les nouveaux messages,
  reactions, mentions et evenements.
- Sur **desktop** (application Tauri), les notifications systeme sont disponibles.
- Pour gerer tes preferences de notification, rends-toi dans ton **Profil**.

---

## 9. Profil et parametres

Depuis ton avatar (en haut a droite ou dans le menu) :

- Modifier ta photo de profil et ton nom d'affichage.
- Changer ton PIN.
- Se deconnecter.

---

## Questions frequentes

**Je ne vois pas mes anciens messages apres reinstallation.**
C'est normal. L'historique est chiffre localement avec ton PIN. Si tu as reinstalle
l'app ou change d'appareil, tu recevras les messages futurs mais pas l'historique passe.

**J'ai oublie mon PIN.**
Reconnecte-toi normalement. Si ta session est encore active, tu peux redefinir
ton PIN dans les parametres. Sinon, une reinstallation cree un nouveau profil de chiffrement
(les anciens messages restes chiffres localement ne seront plus accessibles).

**Je ne recois pas les notifications.**
Verifie que les notifications sont autorisees pour Canari dans les parametres de ton
appareil (Parametres -> Applications -> Canari -> Notifications).
