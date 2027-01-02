<script lang="ts">
  import LegalDocument from '$lib/components/legal/LegalDocument.svelte';
  import { m } from '$lib/paraglide/messages';
  import { onMount } from 'svelte';
  import { refreshAppVersionCheck, serverRetention } from '$lib/stores/appVersionCheck.svelte';
  import { retentionInForce } from '$lib/legal/retention';
  import { durationLabel } from '$lib/legal/retentionLabel';
  import { getLocale } from '$lib/paraglide/runtime';

  /**
   * THE DURATIONS AN ADMIN SETS ARE RENDERED FROM THE SAME SOURCE THE SERVICES READ (owner,
   * 2026-11-14): `GET /api/version`'s `retention`, from `platform_config` - never a number typed in
   * this text, so the policy and the code cannot disagree. The page has no prerendered or
   * server-rendered body (`ssr = false` in the root layout), so it shows the live answer, else this
   * session's cached one DATED ("valeurs du ..."), else - offline with no answer ever read here - the
   * values each setting is created with, and says so above the table (docs/wiki/retention-settings.md).
   */
  const retention = $derived(retentionInForce(serverRetention()));
  const readOn = $derived(
    retention.readAt === null
      ? ''
      : new Intl.DateTimeFormat(getLocale(), { dateStyle: 'long', timeStyle: 'short' }).format(
          retention.readAt
        )
  );

  onMount(() => {
    void refreshAppVersionCheck({ reuseAnswer: true }).then(() => {
      if (serverRetention()?.live !== true) {
        console.warn(
          `[privacy] the retention durations could not be read from the server - ${serverRetention() ? 'an earlier answer of this session is shown, dated' : 'the defaults are shown'}, and the page says so`
        );
      }
    });
  });

  /**
   * The document's own sections, in order. Numbered here because the DOCUMENT numbers
   * them - the rail renders the label verbatim and never counts.
   *
   * Every statement below is backed by the code or by the wiki page named in
   * docs/wiki/compliance/register-of-processing.md, which is the Art. 30 register this text is the
   * public face of. CHANGE ONE, CHANGE THE OTHER, and bump `updated`.
   */
  const sections = [
    { id: 'qui', label: '1. Qui sommes-nous' },
    { id: 'collecte', label: '2. Données traitées' },
    { id: 'finalites', label: '3. Finalités et bases légales' },
    { id: 'tiers', label: '4. Destinataires et sous-traitants' },
    { id: 'transferts', label: "5. Transferts hors de l'UE" },
    { id: 'retention', label: '6. Durées de conservation' },
    { id: 'local', label: '7. Cookies et stockage local' },
    { id: 'stockage', label: '8. Hébergement et sécurité' },
    { id: 'age', label: '9. Âge minimum et mineurs' },
    { id: 'droits', label: '10. Vos droits et comment les exercer' },
    { id: 'violation', label: '11. Violation de données' },
    { id: 'modifications', label: '12. Modifications' },
    { id: 'contact', label: '13. Contact' },
  ];
</script>

<LegalDocument
  title={m.legal_privacy_title()}
  subtitle={m.legal_privacy_subtitle()}
  updated="02/01/2027"
  {sections}
>
  <!-- 1 -->
  <section id="qui">
    <h2>1. Qui sommes-nous</h2>
    <p>
      <strong>Canari</strong> est une application de messagerie et de vie associative développée
      pour les élèves et le personnel de l'École des Mines de Saint-Étienne (EMSE) par l'association
      <strong>Rootz</strong>. Elle n'est pas éditée par l'administration de l'École.
    </p>
    <div class="legal-block">
      <p><strong>Responsable du traitement :</strong> Association Rootz - EMSE</p>
      <p>
        Maison des Élèves de l'École des Mines, 20 Boulevard Alexandre de Fraissinette, 42100
        Saint-Étienne, France
      </p>
      <p>
        <strong>Contact :</strong>
        <a href="mailto:bureau@rootz-emse.fr">bureau@rootz-emse.fr</a>
      </p>
    </div>
    <p>
      La présente politique s'applique à l'application Canari sur toutes les plateformes (Android,
      iOS, bureau Windows/macOS/Linux, web) et à ses serveurs. La connexion passe par
      <strong>MiConnect</strong>, le service de connexion des associations, qui publie ses propres
      conditions ; les autres services de l'écosystème (MiGallery, Sky, Le Cercle) ont chacun les
      leurs.
    </p>
  </section>

  <!-- 2 -->
  <section id="collecte">
    <h2>2. Données traitées</h2>
    <dl class="legal-terms">
      <div>
        <dt>Identité et profil</dt>
        <dd>
          Prénom, nom, identifiant de connexion, promotion, formation, campus, parcours et
          appartenances (élève, personnel, Maison des Élèves), transmis par MiConnect à chaque
          connexion, ainsi que le fait que votre compte MiConnect est lié ou non à votre compte
          Alumni (pour vous rappeler de le lier) ; la biographie que vous écrivez. Quand vous ouvrez
          MiGallery ou Le Cercle depuis Canari, le serveur de Canari lit aussi chez MiConnect, sans
          le conserver, ce qui décide de votre accès à ces sites (parcours, appartenances, qualité
          de cotisant Alumni de l'année et lien Alumni), pour vous y ouvrir déjà connecté seulement
          si MiConnect vous y laisserait entrer. Si votre compte MiConnect a été créé par le CAS de
          l'École, Canari reçoit aussi, à chaque connexion, votre adresse e-mail de l'École : son
          serveur ne garde jamais cette adresse, seulement sa catégorie (élève ou personnel), qui
          décide si la messagerie de l'École vous est proposée, et une empreinte calculée avec une
          clé secrète du serveur (sans cette clé, l'empreinte ne permet de vérifier aucune adresse),
          qui permet de montrer votre photo de profil Canari à un membre qui reçoit un mail de vous
          dans l'onglet Mail (voir « Messagerie de l'École » ci-dessous). L'adresse elle-même n'est
          gardée que sur votre appareil, pour pré-remplir la connexion à cette messagerie, jusqu'à
          votre déconnexion. Canari ne reçoit pas l'adresse enregistrée chez les Alumni ni votre
          adresse e-mail personnelle, et ne connaît pas votre mot de passe. Votre photo de profil
          est servie par MiGallery : vous la choisissez et la recadrez sur MiGallery, parmi les
          photos où il vous reconnaît. Canari ne garde que votre choix éventuel de n'afficher aucune
          photo, jamais une photo. {m.legal_privacy_alumni_duplicate_review()}
          {m.legal_privacy_signin_source()}
        </dd>
      </div>
      <div>
        <dt>Messagerie de l'École</dt>
        <dd>
          Quand l'onglet Mail est ouvert, Canari affiche votre boîte mail de l'École sans en rien
          garder (principe 1 de « Nos principes », vos messages sont à vous). Dans l'application
          installée, votre appareil ouvre lui-même une connexion chiffrée avec le serveur mail de
          l'École, sans passer par le serveur de Canari, qui n'en voit rien. Sur le site web, le
          serveur de Canari relaie ces octets chiffrés sans pouvoir les lire, et n'en connaît que
          l'heure, la durée et le volume de chaque connexion, rattachés à votre compte. Vos mails
          restent dans la mémoire de l'application le temps de les lire et ne sont jamais copiés
          ailleurs. Seul le mail que vous êtes en train d'écrire est gardé sur votre appareil,
          chiffré avec la clé de cet appareil et rattaché à la boîte d'où vous l'écrivez, pour qu'un
          réseau perdu ou une fermeture de l'application ne vous le fasse pas perdre : il est effacé
          dès que le serveur de l'École le détient, et à la déconnexion de la boîte (il reste sur
          l'appareil, rattaché à sa boîte, si le service Mail est coupé côté serveur). Une seule
          chose d'une boîte mail parvient au serveur de Canari, pour afficher la photo Canari des
          expéditeurs qui sont membres : quand l'application affiche la liste ou une conversation,
          elle lui envoie les adresses de l'École (etu.emse.fr, emse.fr) des expéditeurs affichés,
          celles de la boîte ouverte, y compris une boîte partagée ou d'association. Le serveur
          apprend donc, au moment de la demande, que ces adresses ont écrit à cette boîte ; il ne
          les conserve pas, ne les inscrit dans aucun journal, et répond seulement lesquelles sont
          des membres de Canari que vous pouvez voir (un blocage, dans un sens ou dans l'autre,
          cache la photo). C'est le prix de ces photos, que nous avons choisi de payer et que nous
          vous disons ici : les adresses extérieures à l'École ne sont jamais envoyées pour cette
          photo Canari, et l'arrivée d'un nouveau mail n'envoie rien (sa notification ne montre une
          photo que si l'application connaît déjà l'expéditeur). Pour que cette photo figure aussi
          dans la notification d'un mail reçu application fermée, votre appareil Android garde,
          chiffrée avec la clé de cette installation, la liste des adresses de l'École dont
          l'application a déjà appris, sur votre écran, qu'elles sont celles de membres de Canari
          que vous pouvez voir, avec l'identifiant du membre : 500 adresses au plus, aucune plus
          vieille que 30 jours (une adresse plus ancienne est retirée du fichier lui-même, pas
          seulement masquée, et une adresse dont le serveur répond ensuite qu'elle n'est plus celle
          d'un membre en est retirée aussi). Cette liste ne quitte jamais l'appareil et ne déclenche
          aucune demande au serveur ; elle est effacée dès qu'un blocage change, à la déconnexion,
          quand vous coupez les notifications de mail et à la suppression du compte. Sur iPhone, il
          n'y a pas de liste : seules les photos des expéditeurs que l'application a reconnus comme
          membres sont gardées, non chiffrées, dans le stockage de l'application, sous un nom
          brouillé par la clé de cette installation (le nom du fichier ne révèle pas qui est
          l'expéditeur), pas plus de 30 jours, et une copie est jointe à la notification ; elles
          sont effacées aux mêmes moments que la liste Android. Ni la liste Android ni les photos
          iPhone ne sont gardées tant que les notifications de nouveaux mails sont coupées. Sur
          Android, les fichiers de photos eux-mêmes (ceux qui servent déjà aux notifications de
          discussion) sont écrits pour toute photo affichée par l'application, y compris dans
          l'onglet Mail, que ce réglage soit coupé ou non. Sur ordinateur, aucune photo n'y est
          ajoutée. Pour un expéditeur extérieur à l'École (jamais pour une adresse etu.emse.fr ou
          emse.fr), l'application affiche sa photo Gravatar s'il en a une (réglage « Photos Gravatar
          des expéditeurs », activé par défaut, que vous pouvez couper) : votre appareil envoie au
          serveur de Canari, avec votre connexion, une empreinte (SHA-256) de l'adresse de
          l'expéditeur, jamais l'adresse elle-même, et c'est le serveur de Canari qui la demande à
          Gravatar (section 4). Le serveur apprend donc, au moment de la demande, l'empreinte des
          expéditeurs extérieurs affichés sur votre écran ; il ne l'inscrit dans aucun journal et
          garde 24 heures en mémoire la réponse de Gravatar pour chaque empreinte, sans la rattacher
          à vous. Vous pouvez y ouvrir n'importe quelle boîte de l'École dont vous avez le mot de
          passe (la vôtre, ou une boîte partagée ou d'association) en tapant son adresse. Votre mot
          de passe n'est conservé que si vous cochez « Se souvenir », et seulement sur votre
          appareil, chiffré avec la clé de cet appareil, avec l'adresse de la boîte qu'il ouvre ; il
          est effacé à la déconnexion. Sur iPhone, si vous activez « Notifications de nouveaux mails
          » avec le mot de passe retenu, Canari retient seulement que cet appareil le demande, et
          lui envoie toutes les dix minutes une notification silencieuse qui ne contient rien
          d'autre que son type : c'est votre iPhone qui consulte alors votre boîte et affiche ce qui
          est nouveau ; le serveur n'apprend ni votre adresse, ni vos mails, ni leur nombre. Ce
          choix est effacé quand vous désactivez la fonction, à la déconnexion et à la suppression
          du compte. Les images distantes d'un mail ne sont chargées que si vous le demandez pour ce
          mail, pour qu'aucun expéditeur ne sache quand et où vous l'avez lu (principe 3, votre
          attention n'est pas à vendre).
        </dd>
      </div>
      <div>
        <dt>Messages privés et de groupe</dt>
        <dd>
          Chiffrés de bout en bout (protocole MLS, RFC 9420) sur votre appareil avant l'envoi. Le
          serveur ne détient que des contenus chiffrés qu'il ne peut pas lire. « Mes notes », votre
          conversation avec vous-même, est chiffrée de la même façon ; l'ancien bloc-notes du
          profil, que le serveur gardait chiffré sous une clé qu'il détenait, y est déplacé par
          votre appareil puis supprimé du serveur, avec sa clé. Il connaît en revanche, en clair :
          les membres de chaque conversation, l'expéditeur, l'heure et la taille de chaque message
          (arrondie par paliers de 256 octets pour les messages envoyés par une application à jour,
          à partir de la version 1.12.6, exacte pour ceux d'une application plus ancienne), mais
          plus le nom des groupes. Pour chaque message envoyé, il garde aussi l'identifiant
          aléatoire que lui donne l'application, avec l'appareil qui l'a envoyé, 90 jours au plus,
          pour ne pas le remettre deux fois si l'application le renvoie après une réponse perdue.
          Pour chaque conversation, il garde aussi l'heure de réception de son dernier message
          visible, sans contenu ni auteur, 90 jours au plus, pour qu'un nouvel appareil affiche vos
          conversations dans l'ordre avant que leur historique n'arrive ; seuls les membres de la
          conversation la reçoivent. Un pseudo donné à un membre dans une conversation voyage
          chiffré comme un message et n'est jamais lu par le serveur : il est gardé sur les
          appareils des membres, avec qui l'a défini et quand, effacé de l'appareil à la
          déconnexion, et il n'apparaît jamais dans une notification. La photo d'un groupe mise par
          une application à jour (à partir de la version 1.12.6) est chiffrée sur votre appareil
          comme une pièce jointe : le serveur ne garde qu'un fichier qu'il ne peut pas ouvrir, avec
          son identifiant et l'heure du changement, et sa clé ne voyage que dans les messages
          chiffrés du groupe. Elle part avec le compte du membre qui l'a mise, et le groupe reprend
          alors ses initiales ; remplacée ou retirée, elle suit la durée de conservation des pièces
          jointes. Une photo de groupe mise par une application plus ancienne reste lisible par le
          serveur tant qu'elle n'est pas remplacée. Pour votre code PIN, le serveur garde une valeur
          de vérification calculée par votre appareil, jamais le code lui-même, pour reconnaître le
          bon PIN sur un nouvel appareil.
        </dd>
      </div>
      <div>
        <dt>Communautés et salons</dt>
        <dd>
          Les messages de salon sont chiffrés de bout en bout. Le nom des communautés et des salons
          et les libellés des rôles sont aussi chiffrés : le serveur n'en conserve qu'une copie
          qu'il ne peut pas lire, en plus de la copie en clair que les versions plus anciennes de
          l'application lisent encore, supprimée à terme. Les membres d'une communauté et les
          accusés de lecture affichés dans un salon restent connus du serveur, qui peut aussi lire
          la photo d'une communauté. Votre application lui indique qui un message de salon
          mentionne. Quand un message de salon est supprimé, le serveur garde son auteur et son
          identifiant aléatoire pendant
          {durationLabel(retention.days.channelTombstoneDays)}, pour ne pas le republier si
          l'application renvoie un envoi interrompu. Le pseudo qu'un modérateur donne à un membre
          dans une communauté est connu du serveur, avec qui l'a défini et quand ; il peut être
          signalé, il disparaît quand le membre quitte la communauté ou supprime son compte, et le
          nom de celui qui l'a défini est effacé à la suppression de son compte. Après l'avoir
          défini, votre appareil peut en garder une copie le temps d'en envoyer la version chiffrée
          : le pseudo y est chiffré, mais la communauté et le membre concernés y restent lisibles.
          Cette copie survit à la déconnexion et est effacée à la suppression de votre compte ou à
          la réinitialisation de l'appareil. Quand un salon est réglé sur « Mentions », le serveur
          garde, pour chaque message qui nomme un membre, l'identifiant du message, celui du membre
          nommé et l'heure, uniquement pour compter ce qui le nomme ; cette ligne est effacée dès
          que le membre a lu le message, quand le message est supprimé, quand le membre quitte la
          communauté ou supprime son compte.
        </dd>
      </div>
      <div>
        <dt>Publications, commentaires, réactions, sondages, CanaReels</dt>
        <dd>
          Contenus que vous publiez volontairement sur le fil, visibles par les membres de la
          plateforme selon l'audience choisie. Le lien d'une publication, personnelle ou d'une
          association, l'ouvre à tout compte Canari connecté qui le reçoit, même hors de cette
          audience, avec les mêmes droits que l'audience (lire, réagir, commenter, voter, republier)
          ; une publication marquée « Entre étudiants » reste fermée au personnel, même par le lien,
          et une publication anonyme ne révèle pas son auteur. Le lien n'élargit ni le fil, ni la
          recherche, ni les notifications, ni les compteurs : ils ne suivent que l'audience.
          Supprimer, masquer ou bloquer arrête le lien ; une capture d'écran, elle, ne s'arrête
          jamais. Une institution (l'École, une Maison des Élèves, l'association des alumni) choisit
          pour chacune de ses publications les espaces qu'elle vise et son public (étudiants,
          personnel ou tous) ; les publics « Personnel » et « Tous » atteignent tout le personnel du
          campus d'un espace coché. Fait partie du personnel un compte qui détient le poste EMSE ou
          ME transmis par MiConnect, qu'il ait ou non aussi un cursus. Les fichiers joints sont
          envoyés avec une clé propre à chacun, que le serveur conserve avec la publication : il
          peut donc les lire, ce n'est pas un chiffrement de bout en bout. Une publication en cours
          d'envoi attend sur votre appareil, avec ses fichiers non chiffrés, jusqu'à ce qu'elle soit
          publiée ou que vous la supprimiez ; une simple déconnexion la conserve, la suppression de
          votre compte l'efface. Quand une publication est supprimée, le serveur garde son
          identifiant et la date de suppression, sans auteur ni contenu, pour qu'un envoi encore en
          route ne la fasse pas réapparaître ; cet identifiant ne désigne plus personne et il est
          conservé sans limite de durée, même après la suppression de votre compte. Une association,
          une liste ou une institution peut vous demander de relayer une de vos publications
          personnelles : la demande (l'association, la liste ou l'institution, le membre qui l'a
          faite, la publication, le nombre de personnes qui la verraient pour la première fois et,
          pour une institution, son public possible) vous est adressée, et rien n'est montré à son
          public tant que vous n'avez pas accepté. Si vous acceptez la demande d'une institution,
          votre publication est vue de son public, y compris de ses membres qui font partie du
          personnel ; si ce public a changé depuis que vous l'avez lu, votre acceptation est refusée
          et le nouveau public vous est montré. Une fois le relais accepté, ceux qui voient votre
          publication suivent le public et les membres ACTUELS de l'association, de la liste ou de
          l'institution (un membre qui part ne la voit plus, un nouveau la voit) ; une entité
          archivée ne la montre plus à personne, et quelqu'un qui ne la voit que grâce à ce relais
          ne peut pas la republier à ses propres abonnés. Vous pouvez retirer ce relais à tout
          moment, c'est le recours si ce public change ; la demande est effacée avec la publication
          ou avec votre compte. Une notification sur une publication n'est affichée que tant que son
          destinataire peut encore la voir, mais une notification déjà reçue sur un appareil ne peut
          pas être rappelée. Une mention, dans une publication ou un commentaire, ne prévient que la
          personne mentionnée qui peut voir la publication, et seulement une fois celle-ci publiée.
          Vous pouvez publier ou commenter de façon anonyme, ou au nom d'une association dont vous
          avez le droit de parler : les autres membres ne voient alors pas votre compte, mais la
          modération et les administrateurs de la plateforme peuvent l'identifier (pour traiter un
          signalement, par exemple), et votre compte reste responsable de ce que vous écrivez. Un
          commentaire écrit au nom d'une association lui appartient : il reste si vous supprimez
          votre compte, détaché de celui-ci.
        </dd>
      </div>
      <div>
        <dt>Directs (quand la fonction est ouverte)</dt>
        <dd>
          Quand vous lancez un direct, la vidéo est découpée sur votre appareil en courts segments,
          chiffrés avant l'envoi avec une clé propre au direct. Notre serveur conserve cette clé
          (chiffrée dans la base de données par un secret du serveur) et la remet aux membres
          autorisés à regarder : <strong>ce n'est donc pas un chiffrement de bout en bout</strong>.
          Le stockage des fichiers et le cache de notre serveur web ne détiennent que des segments
          chiffrés ; notre serveur, qui détient la clé, pourrait les déchiffrer, mais il ne
          déchiffre un contenu de direct que pour vérifier un message du chat signalé (voir «
          Signalements, blocages et modération »). Le serveur connaît en clair : qui diffuse et au
          nom de quelle association, les heures de début et de fin du direct et la raison de sa fin,
          le titre du direct si vous lui en donnez un (en clair, comme le texte d'une publication),
          la taille de chaque segment, les membres que vous retirez du direct, et, pour chaque
          spectateur, le fait qu'il regarde (son compte et l'heure de sa dernière lecture). Le
          nombre de spectateurs est affiché à vous et à ceux qui regardent. Pendant le direct, votre
          application envoie environ toutes les 16 secondes une image fixe de la vidéo, chiffrée
          avec une clé dérivée de celle du direct qui n'ouvre que cette image, et qui remplace la
          précédente (celle-ci est supprimée au remplacement suivant) : la carte du direct en haut
          du fil la montre, avec le titre et le nombre de spectateurs, aux membres autorisés à
          regarder, sans qu'ils rejoignent le direct. À votre arrivée sur un direct, le serveur
          retient que vous êtes arrivé (votre compte, au plus six heures après la fin du direct), et
          une ligne « X a rejoint », avec votre nom, apparaît dans le chat pour les autres
          spectateurs et pour la personne qui diffuse, sauf pour un compte avec lequel un blocage
          existe dans un sens ou dans l'autre, sauf pour les spectateurs que la personne qui diffuse
          a retirés, et sauf si le chat vous est masqué ; au plus trois noms à la fois, le reste est
          compté. Aucune fonction de Canari ne montre la liste de ceux qui regardent à un instant
          donné. Les messages du chat sont chiffrés avec la même clé ; leur auteur est connu du
          serveur et son nom est affiché aux autres spectateurs. Les réactions (cœur, rire, bravo,
          feu, poussin) ne sont pas chiffrées : le serveur enregistre qui réagit et compte les
          réactions. <strong>Rediffusion :</strong> un direct d'au moins 30 secondes devient une
          publication de rediffusion, visible par le même public que le direct pendant la durée
          indiquée en section 6, avec le temps qu'il lui reste ; elle garde au plus les 3 dernières
          heures de la vidéo (les mêmes segments chiffrés, avec la clé du direct et sa dernière
          image d'aperçu), son titre comme texte, et reçoit commentaires et réactions comme une
          publication. Les réactions du direct ne sont pas rediffusées : elles sont supprimées quand
          la rediffusion est publiée. <strong>Chat conservé avec la rediffusion :</strong> lorsque
          l'app l'indique sous la zone de saisie du chat (« Tes messages sont conservés avec la
          rediffusion »), les messages que vous envoyez pendant que cette indication est affichée
          sont conservés avec la rediffusion (c'est enregistré pour chaque message au moment de
          l'envoi, jamais déduit ensuite : un message écrit avant l'indication, ou depuis une
          version de l'app qui ne l'affiche pas, est supprimé à la publication), toujours chiffrés
          avec la clé du direct, avec leur place dans la vidéo, et supprimés avec elle (au plus 3
          jours, jamais plus), quelle que soit la cause de la suppression. Les messages masqués,
          ceux d'un spectateur retiré et ceux antérieurs à la première image ne sont pas conservés.
          Vous pouvez retirer vous-même un de vos messages de la rediffusion à tout moment, et la
          suppression de votre compte supprime vos messages. Sans cette indication, le chat n'est
          pas rediffusé : il est supprimé quand la rediffusion est publiée. Elle ne peut être ni
          republiée ni repartagée dans un fil ; ceux qui peuvent la voir peuvent l'enregistrer sur
          leur appareil, comme un CanaReel. Aucune notification ne l'annonce, et la regarder ne
          prend pas de place de spectateur. Un direct coupé par la modération ou arrêté par la
          suppression du compte n'en laisse pas, et la suppression du compte de la personne qui
          diffusait met fin à ses rediffusions, y compris celles d'une association. Si l'Éditeur
          désactive les rediffusions, un direct lancé ensuite n'est pas enregistré. Avant votre
          premier direct, et de nouveau quand elles changent, vous acceptez les règles de
          publication : la version acceptée et sa date sont conservées. Pour limiter les abus, le
          serveur garde aussi l'heure de chacun de vos démarrages pendant une heure. Les journaux
          techniques notent les débuts et fins de direct, les coupures et les retraits de
          spectateurs, avec le début de l'identifiant du compte concerné, et, comme pour toute
          requête, le serveur web journalise l'adresse IP de chaque lecture.
        </dd>
      </div>
      <div>
        <dt>Abonnements et demandes d'abonnement</dt>
        <dd>
          Pour suivre une personne, vous lui envoyez une demande : elle reçoit une notification à
          votre nom, puis l'accepte ou la refuse ; un refus n'est signalé à personne. Si elle
          accepte, vous en êtes notifié. Sont conservées la demande et sa date, puis, si elle est
          acceptée, la date d'acceptation ; un refus supprime la demande. Vous pouvez consulter la
          liste de vos abonnés et en retirer quelqu'un. Une personne dont vous avez accepté la
          demande, comme une personne qui vous suivait déjà avant l'arrivée des demandes
          d'abonnement, voit vos publications personnelles et vos directs, quels que soient son
          campus, sa formation ou son espace, y compris un membre du personnel, et y compris les
          publications parues avant votre acceptation ; elle est notifiée quand vous publiez ou
          lancez un direct. Elle trouve vos publications dans son onglet « Pour toi » et dans la
          recherche, pas dans « Campus », qui reste limité aux espaces ; un direct en cours lui est
          montré quel que soit l'onglet. Les commentaires, les réactions, les votes aux sondages et
          les messages du chat d'un direct sur une de vos publications personnelles sont lus par
          tout son public, qui comprend donc ces abonnés. Elle ne voit jamais ce que vous publiez de
          façon anonyme. La retirer de vos abonnés ou se désabonner lui retire aussitôt cet accès ;
          un blocage, dans un sens ou dans l'autre, le lui retire aussitôt et supprime l'abonnement,
          qui ne revient pas quand le blocage est levé : il faut une nouvelle demande. Une
          notification sur une de vos publications disparaît de ses notifications dès qu'elle ne
          peut plus voir la publication ; une notification déjà reçue sur son appareil ne peut pas
          être rappelée. Pour ne jamais notifier deux fois la même personne et limiter le nombre de
          nouvelles demandes par jour, le serveur garde aussi le fait qu'une demande (ou son
          acceptation) a déjà été notifiée entre deux comptes, et sa date, même après un retrait, un
          refus ou un blocage. Suivre une association ne demande rien à personne.
        </dd>
      </div>
      <div>
        <dt>Anniversaire</dt>
        <dd>
          Facultatif : le jour et le mois de votre anniversaire, jamais l'année, et aucun âge n'est
          calculé ni affiché. Vous choisissez qui voit la date sur votre profil : toute l'école, vos
          abonnés acceptés (le choix par défaut) ou personne ; une personne bloquée, dans un sens ou
          dans l'autre, ne la voit jamais. Le jour venu (à l'heure de Paris ; un anniversaire du 29
          février est fêté le 28 les années non bissextiles), un cercle festif entoure votre photo
          partout dans l'application et votre profil indique que c'est votre anniversaire, pour tout
          membre qui peut voir votre profil, quel que soit ce choix ; la date elle-même n'est pas
          montrée à ceux qui ne peuvent pas la voir. Le matin du jour, vos abonnés acceptés qui
          peuvent voir la date reçoivent une notification (« C'est l'anniversaire de ... ») ; ils
          peuvent couper cette catégorie dans leurs réglages de notifications. Une date enregistrée
          compte à partir du lendemain ; vos abonnés sont prévenus au plus une fois tous les 300
          jours, et le serveur garde pour cela le dernier jour où ils l'ont été. Le cercle festif ne
          s'affiche que les jours où cette notification a été ou peut être envoyée. Une nouvelle
          date ne peut être enregistrée qu'une fois tous les 30 jours (la retirer puis la remettre
          compte comme un changement ; une correction le jour même reste possible) : le serveur
          garde à cette fin le moment où vous avez enregistré une date, sans la date elle-même. Si
          vous retirez la date après que vos abonnés ont été prévenus, le serveur garde seulement
          une date « pas de notification avant le » (le jour de cette notification plus 300 jours,
          ce qui permet de situer approximativement votre dernier anniversaire) : aucune nouvelle
          date n'est annoncée ni fêtée avant elle. Vous pouvez retirer la date à tout moment depuis
          votre profil.
        </dd>
      </div>
      <div>
        <dt>Republications par les membres</dt>
        <dd>
          Vous pouvez republier une publication que vous voyez directement pour vos propres abonnés,
          réels compris ; une publication que vous ne voyez que parce qu'une personne que vous
          suivez l'a republiée ne peut pas être republiée à nouveau. Une publication que vous
          republiez devient visible de vos abonnés acceptés (jamais d'une demande en attente), quels
          que soient leur campus, leur formation ou leur espace, dans la recherche et dans leur
          onglet « Pour toi », celle d'une association comprise, jamais dans « Campus » ; ceux qui
          ne la voyaient pas encore reçoivent une notification à votre nom, une seule fois par
          publication, quel que soit le nombre de republications. Ils voient que vous l'avez
          republiée ; une personne qui ne vous suit pas ne le voit pas. Une publication personnelle
          n'est republiée qu'avec l'accord de son auteur : le réglage « Autoriser mes abonnés à
          republier mes posts » est activé par défaut, et l'auteur peut le changer pour tout son
          compte ou publication par publication ; le désactiver retire aussitôt les republications
          qu'il ne couvre plus. Une publication d'une association, d'une liste ou d'une institution
          qui s'adresse à au moins un campus ou une formation est republiée sans accord, mais
          n'atteint que vos abonnés acceptés ; celle d'une association, d'une liste ou d'une
          institution réservée à ses membres ne peut pas être republiée. Une publication anonyme
          n'est jamais republiée. Un blocage, dans un sens ou dans l'autre, empêche la republication
          et la retire aussitôt entre les personnes concernées, et un lecteur bloqué par l'auteur ou
          par vous ne la voit pas. Votre republication cesse d'atteindre vos abonnés dès que vous ne
          voyez plus vous-même la publication (l'auteur vous retire de ses abonnés, vous cessez de
          le suivre, vous quittez l'association qui la porte) ou que votre compte est restreint, et
          la notification qu'elle leur a envoyée n'est plus affichée. Sont conservés : la
          republication (la publication, votre compte et sa date), le réglage de chaque auteur, le
          choix fait pour chaque publication et, pour ne jamais notifier deux fois la même personne,
          le fait qu'un lecteur a déjà été notifié d'une publication, ou qu'elle lui a déjà été
          annoncée, par une republication, et sa date, jusqu'à l'effacement de la publication ou de
          son compte.
        </dd>
      </div>
      <div>
        <dt>Suggestions et activité de vos abonnements</dt>
        <dd>
          Les suggestions dans l'application sont activées par défaut et se coupent en un geste : le
          réglage « Suggestions dans l'app » des notifications couvre les comptes à suivre, les
          publications suggérées dans « Pour toi » et les tendances de la cloche ; désactivé, rien
          de ce qui suit n'est calculé pour vous. Les notifications push de tendance sont
          désactivées par défaut, y compris pour les comptes créés avant le 11 novembre 2026, et ne
          vous sont envoyées que si vous les activez ; couper les suggestions dans l'app les coupe
          aussi. Si vous aviez désactivé « Suggestions », les deux restent désactivés. Activées, des
          personnes et des associations à suivre vous sont proposées à partir de ce que le service
          sait déjà (les personnes suivies par celles que vous suivez, vos associations, votre
          campus, votre formation et votre promotion) ; une suggestion que vous écartez ne revient
          plus, et ce choix est conservé jusqu'à l'effacement de votre compte. Des publications
          populaires de personnes de votre espace, que vous voyez déjà, peuvent apparaître dans «
          Pour toi » marquées « Suggestion » ; cet onglet range les publications selon leur
          fraîcheur et le nombre de personnes qui y ont réagi ou les ont commentées, sans autre
          donnée sur vous. Quand une publication de votre espace (votre campus ou votre formation,
          jamais par un abonnement ou un accès nominatif) fait réagir au moins dix personnes dans
          les 24 heures qui suivent sa publication, elle peut vous être suggérée par une
          notification, une fois par jour et deux fois par semaine au plus ; son auteur ne l'est
          pas. Cette suggestion peut nommer une personne que vous suivez (abonnement accepté) qui a
          aimé la publication, et dire combien d'autres personnes l'ont aimée ; elle ne nomme jamais
          l'auteur, ni une personne avec qui un blocage existe. Vous pouvez être nommé ainsi auprès
          de vos abonnés acceptés quand vous aimez une publication qu'ils voient déjà, seulement si
          vous activez « Partager mon activité » dans les réglages (désactivé par défaut). La
          notification conservée chez votre abonné garde l'identifiant de votre compte, jamais votre
          nom : votre nom n'y est affiché que tant que vous aimez toujours la publication, que le
          partage est activé, qu'il vous suit et qu'aucun blocage n'existe entre vous ; l'effacement
          de votre compte retire cet identifiant. Une notification déjà reçue sur un téléphone ne
          peut pas être retirée. Les notifications non essentielles (suggestions, réactions et
          commentaires sur vos publications, publications des personnes suivies, republications,
          ouvertures de réservations et d'événements) n'arrivent pas plus de trois fois par jour sur
          votre téléphone ; les autres restent dans vos notifications. Sont conservés : votre
          réglage, le fait qu'un lecteur a déjà été prévenu d'une publication (jusqu'à l'effacement
          de la publication ou de son compte), le nombre de ces notifications reçues chaque jour
          (sept jours) et le nombre de suggestions reçues chaque semaine (quatorze jours après la
          fin de la semaine). Une tendance pour une publication que cet appareil a déjà affichée ne
          vous est pas notifiée ; cette vérification se fait sur l'appareil (section 7). Pour que le
          repère « Nouveau » soit le même sur tous vos appareils et que « Pour toi » commence par ce
          que vous n'avez pas encore vu, Canari conserve une seule date par compte : celle de la
          publication la plus récente que votre fil vous a montrée, jamais la liste des publications
          vues, jusqu'à l'effacement de votre compte.
        </dd>
      </div>
      <div>
        <dt>Notification « Nouvelles photos de toi » (MiGallery)</dt>
        <dd>
          Quand de nouvelles photos vous concernent, MiGallery (association MiTV) le dit à Canari,
          qui ne vous prévient que si vous avez activé la notification « Nouvelles photos de toi sur
          MiGallery » dans Paramètres &gt; Notifications. MiGallery ne sait pas si vous l'avez
          activée : il envoie à Canari votre identifiant MiConnect et deux nombres, celui des
          nouvelles photos et celui des photos à confirmer de votre côté. Aucune photo, aucune
          donnée de visage, aucun nom d'album ne quitte MiGallery. Canari vérifie ces nombres puis
          les jette : ils ne sont ni enregistrés ni écrits dans les journaux, pour aucune personne.
          Canari garde seulement un reçu par envoi de MiGallery (la source, une clé qui évite
          d'envoyer deux fois, le nombre de destinataires, aucune personne), 90 jours, et, pour les
          seules personnes qui ont activé cette notification, une ligne d'attente avec l'identifiant
          du compte, supprimée dès que la notification est remise et avec le compte à son
          effacement. La notification est une phrase fixe (« Nouvelles photos de toi »), sans
          nombre, sans photo et sans nom : Google et Apple n'en voient rien d'autre. Elle n'est
          envoyée qu'à un téléphone en notifications sans contenu. Elle est désactivée par défaut ;
          vous la coupez en un geste, dans les mêmes réglages, et Canari ne vous envoie alors plus
          rien. Si un envoi de MiGallery vous concerne alors que la notification est désactivée,
          Canari retient seulement un indicateur (l'identifiant de votre compte, rien sur les
          photos, les albums ou leur nombre) pour vous proposer UNE seule fois, dans la liste des
          notifications, de l'activer ; que vous acceptiez ou refusiez, il n'est jamais reproposé.
          De son côté, MiGallery garde la liste des couples (membre, photo) déjà annoncés, pour ne
          pas annoncer deux fois la même photo ; cette liste est effacée au retrait de votre accord
          de reconnaissance faciale et à la suppression de votre compte MiGallery.
        </dd>
      </div>
      <div>
        <dt>Lecteurs nommés (accès en lecture accordé à une personne)</dt>
        <dd>
          Un administrateur de la plateforme peut accorder à une personne nommée, par exemple un
          responsable de l'École ou de la Maison des Élèves, un accès en lecture aux publications
          des associations, des listes et des institutions d'un campus ou d'une formation. Cet accès
          est nominatif : il ne vient ni de l'espace de la personne ni de son appartenance à une
          association. Il donne à cette personne la lecture de ces publications et des directs de
          ces associations, la possibilité d'y réagir, de les commenter et de voir les commentaires
          et qui a réagi ou voté quoi, comme à toute personne qui voit une publication. Il n'ouvre
          jamais les publications personnelles d'un membre ni une publication marquée « Entre
          étudiants », et il ne permet pas de publier ; une personne nommée n'est pas notifiée des
          publications qu'elle lit ainsi. Sur un direct d'association que seul cet accès lui ouvre,
          elle regarde le direct et envoie des réactions flottantes, sans lire ni écrire de message
          du chat. L'option « voit les commentaires » qui existait jusqu'au 23 décembre 2026
          n'existe plus. Une personne qui voit déjà une publication par ses propres moyens (son
          espace, son association, une republication, un abonnement accepté) garde tout ce que cela
          lui donne (dont le chat d'un direct). Sont conservés : le compte de la personne nommée, le
          campus et la formation concernés, l'administrateur qui a accordé l'accès, la date ; chaque
          octroi ou retrait (et, avant le 23 décembre 2026, chaque changement de l'option) est
          inscrit dans un journal consultable des seuls administrateurs. La personne nommée ne peut
          pas consulter cette liste ; vous pouvez nous demander si vous y figurez.
        </dd>
      </div>
      <div>
        <dt>Associations, cotisations, formulaires et paiements</dt>
        <dd>
          Si vous demandez la création d'une association ou d'une liste, la demande (votre compte,
          le nom, la description et le type demandés, le BDE de votre espace, la réponse et son
          motif éventuel) est lue par vous, par les gestionnaires de ce BDE et par les
          administrateurs de la plateforme ; elle est supprimée avec votre compte. Vos adhésions et
          rôles, vos cotisations, vos réponses aux formulaires (et, si le formulaire vous laisse
          modifier votre réponse, la date de votre dernière modification, visible de ceux qui le
          gèrent, sans historique des versions précédentes) et vos achats (montant, produit, statut,
          identifiant de la transaction chez Lydia). L'auteur d'un formulaire choisit lesquelles de
          vos informations de compte accompagnent chaque réponse : nom, prénom, promo et formation,
          statut élève ou personnel, campus (chacune séparément ; nom et prénom par défaut). Elles
          sont lues sur votre compte au moment où vous envoyez la réponse, conservées avec elle
          telles qu'elles étaient alors, et lues par ceux qui gèrent le formulaire (liste des
          réponses et export) ; le formulaire vous dit lesquelles avant l'envoi. Un formulaire
          anonyme n'en joint aucune, sauf, si son auteur l'a coché, votre promo et votre formation :
          elles sont alors lues sur votre compte (toutes celles de votre compte, si vous en avez
          plusieurs), le formulaire vous le dit avant l'envoi, et elles accompagnent votre réponse
          sans votre nom ni rien d'autre qui vous désigne ; ceux qui gèrent le formulaire voient,
          pour chaque réponse, si la promo et la formation viennent du compte ou ont été indiquées
          (dans un petit groupe, une promo et une formation peuvent suffire à reconnaître
          quelqu'un). S'il demande votre statut ou votre campus, c'est vous qui les indiquez, sans
          lien avec votre compte ; un invité indique lui-même sa promo et sa formation. Quand un
          responsable d'association enregistre l'issue d'un paiement non livré (remboursé ou
          cotisation attribuée), Canari garde cette issue, sa date et l'identifiant du responsable.
          Quand une association vous rembourse un paiement depuis Canari, Canari garde le
          remboursement : le paiement concerné, le montant, total ou partiel, le motif saisi, la
          date, l'identifiant du responsable qui l'a demandé (et de celui qui l'a vérifié si Lydia
          ne l'avait pas confirmé) et la réponse de Lydia. Le motif est écrit librement par le
          responsable : il peut nommer une personne, et il figure tel quel dans le relevé que les
          responsables du compte de paiement de l'association peuvent télécharger. Quand une
          association accepte de recevoir les paiements d'une autre entité (une liste, par exemple),
          Canari garde l'identifiant du responsable qui a accepté, à quel titre et la date. Un
          remboursement total retire ce que le paiement avait apporté (la cotisation, la place du
          formulaire), sauf une recharge du Cercle, dont le solde ne change pas. Aucune donnée
          bancaire n'est reçue ni conservée par Canari. Les réponses à un formulaire sont effacées
          un an après la fermeture du formulaire (ou son archivage) ; le montant et la date d'un
          paiement restent dans la comptabilité de l'association, sans les réponses ; un paiement ne
          peut alors plus être remboursé depuis Canari. Les fichiers déposés dans un formulaire (par
          exemple un CV) sont lisibles par l'association qui l'a créé. Une image ajoutée à une
          question par l'auteur d'un formulaire est publique : quiconque a le lien du formulaire
          peut la voir, sans compte. Elle est effacée quand plus aucun formulaire ne l'affiche. Les
          modifications d'un formulaire en cours d'écriture sont enregistrées au fur et à mesure
          comme brouillon (le contenu du formulaire, sans le nom de qui l'a écrit), vidé à la
          publication ou à l'abandon et supprimé avec le formulaire. Quand le BDE de votre espace
          publie la carte de la vie associative, votre nom, votre photo de profil et votre rôle dans
          les associations qui y figurent peuvent y être affichés, visibles de tous sans compte sur
          le portail, jusqu'à la prochaine publication ou la suppression de votre compte, qui les en
          retire. Quand le BDE de votre espace publie le calendrier d'un mois, Canari conserve la
          photo de fond choisie tant qu'un mois enregistré l'utilise, et le PDF et le PNG publiés
          (titres et organisateurs des événements, sans nom de personne, dessinés sur cette photo)
          jusqu'à leur retrait ou la publication suivante : la photo reste donc visible dans ces
          fichiers tant qu'ils ne sont pas remplacés ou retirés. Quand un fichier n'est plus utilisé
          (remplacé, retiré, ou l'espace supprimé), Canari cesse aussitôt d'en servir la clé de
          déchiffrement, le libère dans l'heure, puis l'efface après le délai d'inactivité des
          fichiers, compté depuis son dernier accès ; les sauvegardes suivent leur propre durée de
          conservation. Seuls les membres connectés dont l'agenda couvre cet espace peuvent les
          télécharger.
        </dd>
      </div>
      <div>
        <dt>Caissiers du compte de paiement Lydia d'une association</dt>
        <dd>
          Quand un responsable des paiements de son association désigne un membre comme caissier du
          compte Lydia de cette association (Responsable, trésorier ou vendeur), Canari transmet à
          Lydia le numéro de téléphone de ce membre, qui reçoit un SMS de Lydia et peut alors
          utiliser l'application Lydia Pro pour l'association. Le numéro est saisi par le
          responsable : le membre n'est pas consulté dans Canari, et c'est par le SMS de Lydia qu'il
          accepte ce rôle ; Canari peut aussi l'en avertir par une notification. Canari garde
          l'identifiant du membre, celui de la personne qui l'a ajouté, son rôle, les dates, et le
          numéro chiffré (illisible sans la clé du serveur) ; seuls ses deux derniers chiffres sont
          affichés. Quand le Responsable change de numéro, l'autre numéro (l'ancien, ou le nouveau
          tant que Lydia ne l'a pas confirmé) est gardé chiffré de la même façon, jusqu'à ce que
          Lydia confirme qu'il a été retiré. Quand un caissier est retiré, Canari demande à Lydia de
          lui ôter ses droits et vérifie auprès de Lydia qu'il n'en a plus ; ses numéros sont alors
          effacés. Ils le sont aussi quand le compte Lydia est délié de l'association. Les deux
          identifiants restent jusqu'à la suppression de votre compte Canari : avant de supprimer la
          ligne, Canari demande à Lydia de retirer vos numéros de caissier. Si Lydia n'a pas encore
          confirmé ce retrait au moment de la suppression, Canari garde le numéro chiffré d'un
          trésorier ou d'un vendeur, sans votre nom ni votre identifiant, jusqu'à ce que Lydia
          confirme qu'il a été retiré, et au plus 30 jours ; il est ensuite effacé. Avant d'ajouter
          un caissier, Canari peut demander à Lydia si le numéro a déjà des droits. Juste avant
          d'envoyer l'ajout, il garde le numéro chiffré et l'identifiant du membre, pour pouvoir le
          refaire s'il échoue en cours de route : cette trace est effacée dès que l'ajout est
          enregistré ou refusé, à la suppression du compte, et au plus tard après 30 jours. Lydia
          conserve ses propres données selon sa politique.
        </dd>
      </div>
      <div>
        <dt>Formulaires publics (réponses sans compte)</dt>
        <dd>
          Une personne sans compte qui répond à un formulaire public laisse ses réponses, et, si le
          formulaire est payant, le montant, le statut du paiement et l'identifiant de la demande
          chez Lydia. Par défaut, rien ne lui est demandé sur son identité : l'auteur du formulaire
          peut lui demander son nom, son prénom et son adresse e-mail (chacun séparément), qui sont
          alors obligatoires, conservés avec la réponse et lus par ceux qui gèrent le formulaire
          (liste des réponses et export). Il peut aussi lui demander sa promo et sa formation, son
          statut (élève ou personnel) et son campus, conservés de la même façon ; un membre connecté
          ne les saisit pas, ils sont lus sur son compte. Si l'adresse e-mail est demandée, c'est
          elle qui est transmise à Lydia pour un paiement en ligne. Sinon, l'adresse e-mail saisie
          pour payer est transmise à Lydia et n'est pas conservée par Canari. Pour un paiement en
          ligne, Canari garde une empreinte du lien de retour (jamais le lien lui-même), qui permet
          de consulter ce paiement. Tant qu'une réponse payante attend son paiement, elle porte une
          empreinte calculée avec une clé secrète (HMAC) à partir du formulaire et du réseau de la
          connexion : l'adresse IPv4, ou le préfixe /64 d'une adresse IPv6. L'adresse elle-même
          n'est pas conservée. Cette empreinte sert uniquement à limiter à trois les réponses en
          attente de paiement depuis un même réseau ; elle est effacée par une tâche planifiée, dans
          les cinq minutes qui suivent le règlement, l'annulation ou l'expiration de la réponse.
        </dd>
      </div>
      <div>
        <dt>Réservations</dt>
        <dd>
          Lorsque vous réservez un créneau (une salle, un objet, un rendez-vous), Canari enregistre
          la réservation : la ressource, le début et la fin, votre identifiant et le nom affiché au
          moment de la réservation, les participants que vous ajoutez et vos réponses aux questions
          de l'espace. Ces réponses ne sont lisibles que par les organisateurs de l'espace et par
          les administrateurs de la plateforme ; les fichiers que vous joignez (PDF ou image, 8 Mo
          au plus) ne sont téléchargeables que par les organisateurs de l'espace, et sont conservés
          en clair sur nos serveurs, sans chiffrement de bout en bout, pour qu'ils puissent les
          lire. Les autres personnes ne voient votre nom que si l'espace l'affiche, sinon seulement
          « occupé ». L'affiche d'un espace est envoyée comme l'image d'une publication, avec une
          clé que le serveur conserve. Un organisateur peut exporter les réservations de son espace
          dans un tableur ; un fichier n'y figure que par un mot, jamais par son contenu. Les
          personnes d'une réservation sont prévenues par une notification de son annulation, d'un
          retrait, d'un ajout et, avant le créneau, par un rappel ; Canari enregistre pour cela le
          délai de rappel que chacun choisit, et l'heure à laquelle ce rappel est parti. Le message
          qu'un organisateur joint à une annulation n'est pas conservé avec la réservation : il ne
          figure que dans la notification. Les organisateurs d'un espace qui l'ont activé dans leurs
          réglages (désactivé par défaut) sont aussi prévenus d'une nouvelle réservation : la
          notification nomme la personne qui l'a faite, le lieu et le créneau, y compris sur l'écran
          verrouillé de l'organisateur. Désactiver ce réglage n'arrête que les nouvelles
          notifications : celles déjà reçues restent dans l'application jusqu'à leur suppression au
          bout de {durationLabel(retention.days.notificationDays)}. Sur un espace accessible par son
          seul lien, la notification sur l'écran verrouillé ne nomme ni l'espace ni l'organisateur.
          Dans l'application, la notification nomme le lieu (l'espace et la ressource, qui peut
          porter le nom d'une personne ; rien sur un espace accessible par son seul lien) et le
          début du créneau. Ces notifications, message, lieu et début du créneau compris, sont
          supprimées au bout de {durationLabel(retention.days.notificationDays)}, comme toute
          notification dans l'application, y compris lorsque l'espace a été supprimé entre-temps.
          Quand vous demandez un lien d'abonnement à l'agenda, Canari enregistre votre identifiant
          et l'agenda choisi (campus, formation ou association) jusqu'à ce que vous révoquiez vos
          liens, que l'association soit supprimée ou que votre compte le soit ; quiconque détient ce
          lien voit ce que vous voyez de cet agenda, et rien de plus.
        </dd>
      </div>
      <div>
        <dt>Appareils et notifications</dt>
        <dd>
          Pour chaque appareil : un identifiant, son nom et son système, la version de
          l'application, ses clés publiques de chiffrement et le jeton de notification attribué par
          Google (FCM) ou Apple (APNs), avec la langue de l'appareil. Si vous réglez la cloche d'un
          compte - une association, ou une personne que vous suivez - sur « Lives seulement » ou «
          Rien », le serveur garde ce choix (le compte concerné et le niveau) pour ne vous envoyer
          que ce que vous avez choisi ; ce compte n'en est pas informé, et ses publications restent
          dans votre fil et dans vos notifications. Suivre ce compte à nouveau rétablit «
          Publications et lives ». Quand une association que vous suivez publie un formulaire, ouvre
          des réservations ou publie un événement, le serveur note que vous devez être prévenu de
          cette ouverture (comme quand vous appuyez sur « Me prévenir ») et si vous l'avez été.
        </dd>
      </div>
      <div>
        <dt>Présence en ligne</dt>
        <dd>
          Tant qu'un de vos appareils est connecté, le serveur note qu'il est en ligne. En dehors
          des administrateurs de la plateforme, seules les personnes avec qui vous partagez une
          conversation ou une communauté voient si vous êtes en ligne. Un blocage ne masque pas
          cette information.
        </dd>
      </div>
      <div>
        <dt>Statistiques d'utilisation (anonymes)</dt>
        <dd>
          Pour savoir si Canari sert et tient la charge, les administrateurs de la plateforme voient
          des chiffres d'ensemble, jamais une personne : combien de personnes différentes ont
          utilisé Canari chaque jour, semaine et mois (au total, par type d'appareil - appli
          Android, iPhone ou ordinateur, site web sur téléphone Android, sur iPhone ou iPad, sur
          ordinateur - et par version de l'application), à quelles heures de la semaine, et chaque
          jour le nombre total de messages, publications, CanaReels, lives, appels et réponses à des
          formulaires nommés sur toute la plateforme. Pour compter les personnes sans garder de
          liste, le serveur ajoute à un compteur probabiliste (HyperLogLog), qui estime un nombre de
          personnes différentes, une empreinte de votre identifiant calculée avec une clé secrète
          (HMAC) qui n'est jamais enregistrée avec ces compteurs : votre identifiant n'y figure pas,
          et sans cette clé on ne peut pas y vérifier si un compte donné a été compté. Votre
          navigateur n'est pas conservé, seul le type d'appareil l'est, et seul un numéro au format
          d'une version de l'application est retenu. Les messages sont comptés comme un volume
          quotidien, jamais par conversation, par personne ni par heure, et sans être lus ; une
          réponse à un formulaire anonyme n'est pas comptée. Nous ne mesurons jamais le temps que
          vous passez sur Canari.
        </dd>
      </div>
      <div>
        <dt>Appels audio et vidéo (quand la fonction est ouverte)</dt>
        <dd>
          Le son et l'image d'un appel sont chiffrés de bout en bout entre les deux appareils : ni
          notre serveur ni Cloudflare ne peuvent les écouter ou les voir, et aucun appel n'est
          enregistré, ni le son ni l'image. La caméra ne s'allume que pendant un appel : quand vous
          passez ou acceptez un appel vidéo, ou quand vous l'allumez pendant l'appel. Elle s'éteint
          quand vous la coupez, quand l'appel se termine et tant que l'application est en
          arrière-plan (elle se rallume à votre retour si elle était allumée). Notre serveur connaît
          en revanche l'appel lui-même : la conversation, qui appelle, si l'appel est demandé en
          vidéo (sans le conserver), qui décroche et depuis quel appareil, l'heure et la durée. Il
          garde l'état d'un appel 4 heures au plus après son début, et ses journaux techniques en
          gardent la trace pendant la durée indiquée en section 6. Une fois l'appel décroché,
          <strong>les deux appareils échangent leurs adresses IP</strong> par l'intermédiaire de
          notre serveur, pour se connecter directement : votre correspondant peut donc connaître
          votre adresse IP, qui peut indiquer approximativement où vous vous trouvez (ville,
          fournisseur d'accès, réseau de l'École). Chaque appareil contacte aussi les serveurs de
          connexion de Cloudflare, qui voient son adresse IP et l'heure ; quand la connexion directe
          est impossible, le son et l'image, toujours chiffrés, passent par le relais de Cloudflare
          (section 4), qui en voit le volume. Un appel que vous ne décrochez pas ne transmet votre
          adresse IP ni à l'appelant ni à Cloudflare. Vous pouvez refuser les appels dans chaque
          conversation, et aucun appel n'est possible entre deux membres dont l'un a bloqué l'autre.
          La conversation garde une ligne « appel » (heure, durée), chiffrée comme vos messages.
          Pour un appel, notre serveur envoie aussi un avis d'appel entrant à chaque appareil d'un
          membre qui accepte les appels dans cette conversation, même si l'application est fermée :
          il ne contient aucun nom, seulement les identifiants techniques de la conversation, de
          l'appel et de l'appelant, s'il s'agit d'un appel vidéo et l'heure de fin de sonnerie ;
          votre téléphone affiche lui-même le nom de l'appelant qu'il connaît déjà (sur iPhone,
          l'alerte envoyée est générique, « Appel entrant »). L'avis qui arrête la sonnerie ne
          contient que l'identifiant de l'appel et la raison de l'arrêt.
        </dd>
      </div>
      <div>
        <dt>Liens partagés</dt>
        <dd>
          Pendant que vous tapez un lien dans un message, même si vous ne l'envoyez pas (un lien
          collé puis effacé, ou à moitié tapé après une pause, compte), votre appareil demande à
          notre serveur de lire la page : il voit alors cette adresse, venue de vous. Si vous
          envoyez le message, votre appareil place le titre, la description et l'image dans le
          message chiffré : les personnes qui le lisent ne demandent rien à notre serveur à
          l'affichage (l'image est téléchargée, chiffrée, depuis notre service de fichiers). Les
          messages envoyés avant la version 1.12.6, et les liens d'une publication, gardent l'ancien
          fonctionnement : l'adresse est envoyée à notre serveur à l'affichage. Quand vous ouvrez un
          lien, votre appareil calcule l'empreinte de son adresse et n'envoie que les quatre
          premiers octets de cette empreinte à Google Safe Browsing (section 4) : l'adresse
          elle-même n'est pas envoyée, et notre serveur ne peut pas la lire (il voit jusqu'à 30
          courts débuts d'empreinte par vérification).
        </dd>
      </div>
      <div>
        <dt>Signalements, blocages et modération</dt>
        <dd>
          Les signalements que vous faites ou qui vous concernent, les personnes que vous bloquez,
          et les éventuelles mesures de modération. Pour un direct : signaler un message du chat
          transmet son texte, que le serveur vérifie contre le message chiffré avant de le garder,
          signé, pour la modération ; c'est un texte que le serveur ne lisait pas avant le
          signalement. De même, signaler le pseudo qu'un membre porte dans une communauté transmet
          le texte que votre appareil affiche ; le serveur ne peut pas le vérifier, il le garde tel
          quel, et seulement jusqu'au traitement du signalement ou jusqu'à ce que ce pseudo soit
          modifié ou effacé, pour que la modération lise ce qui a été signalé. Une coupure par la
          modération est enregistrée (le direct, la personne qui diffusait, l'association, le
          modérateur, le motif, une note éventuelle de la modération qui ne vous est pas montrée,
          les heures) ; une coupure peut viser un direct en cours ou un direct qui vient de se
          terminer, et celle d'un direct diffusé au nom d'une association compte pour la personne
          qui diffusait. Vous en êtes prévenu sans que le nom du modérateur soit indiqué, sauf pour
          une première coupure d'un direct déjà terminé, qui n'est pas notifiée. Toute coupure à
          partir de la deuxième en 90 jours suspend automatiquement le droit de lancer un direct
          pendant 30 jours à compter de la coupure ; chaque coupure est décidée par une personne,
          jamais par un nombre de signalements. Un retrait du droit de diffuser est enregistré de la
          même façon. Un blocage, dans un sens ou dans l'autre, empêche de voir le direct de l'autre
          et masque ses messages et réactions dans un chat, mais il ne retire personne du nombre de
          spectateurs. Quand l'administration de la plateforme ou un modérateur du BDE de vos
          espaces efface votre bio, le texte effacé est conservé avec l'identité et la fonction de
          la personne qui l'a effacée et son motif, pour qu'une erreur puisse être réparée ; ce
          n'est jamais réécrit et vous pouvez écrire une nouvelle bio. Le texte effacé est supprimé
          au bout de 90 jours ; il reste alors seulement la trace de l'acte (qui, sa fonction, le
          motif, la date), qui disparaît avec votre compte. Un administrateur de la plateforme peut
          suspendre votre compte dans Canari seulement (MiConnect n'est pas concerné), pour un motif
          écrit qui vous est montré avec la date : vos sessions s'arrêtent, mais rien de vos
          messages ni de vos appareils n'est lu ni effacé, les autres membres de vos conversations
          n'en sont pas informés, et la levée de la suspension vous laisse retrouver votre compte en
          vous reconnectant. La suspension et sa levée sont inscrites (qui, pour qui, le motif, la
          date), pour l'administration de la plateforme seule, et cette trace disparaît avec votre
          compte. Chaque acte de modération (masquer, supprimer, couper un direct, restreindre un
          compte, traiter un signalement, ouvrir un contenu non publié pour le modérer...) est
          inscrit dans un journal : l'acte, qui l'a fait et à quel titre, le contenu ou la personne
          visés, le lieu (l'association, le BDE ou l'institution), le motif s'il y en a un, la date.
          Ce journal est lu par les autres modérateurs du même lieu et par l'administration de la
          plateforme. Une personne ne lit pas les actes qui visent son compte ou ses publications et
          directs ; pour un commentaire ou une ligne de chat, le journal ne garde pas son auteur
          mais la publication ou le direct où il se trouvait, que seul leur auteur ne lit pas. Il
          est supprimé au bout de 90 jours, et votre nom en sort à la suppression de votre compte.
          Dans une communauté, quand un modérateur efface le pseudo d'un membre ou supprime un
          message qui n'est pas le sien, l'acte est inscrit dans un journal propre à cette
          communauté : l'acte, qui l'a fait, la personne ou le message visés (jamais un nom, un
          motif ni le texte du message). Seuls les modérateurs actuels de la communauté le lisent,
          pas l'administration de la plateforme ; il est supprimé au bout de 90 jours, même si la
          communauté est supprimée avant, et votre nom en sort à la suppression de votre compte.
          Quand un modérateur ou l'administration masque ou supprime votre publication, votre
          commentaire ou votre rediffusion, ou restreint votre compte, une notification de l'app
          vous dit quel lieu (l'administration de Canari, un BDE ou une institution) est à l'origine
          de l'acte et, s'il y en a un, le motif, jamais la personne qui l'a décidé ; elle est
          écrite à partir de ce journal, n'est jamais envoyée sur votre téléphone, se désactive dans
          les réglages de notifications (« Avis de modération »), ce qui ne retire pas les avis déjà
          affichés, et est conservée comme vos autres notifications ; celle d'un CanaReel survit à
          la suppression du CanaReel.
        </dd>
      </div>
      <div>
        <dt>Données techniques</dt>
        <dd>
          Adresse IP, date, requête et navigateur (journaux du serveur) ; pour chaque session, la
          dernière adresse IP, l'appareil et les dates d'usage ; sur Android, la partie publique de
          la clé de restauration de la session (voir « Sessions » ci-dessous).
        </dd>
      </div>
      <div>
        <dt>Aides déjà vues</dt>
        <dd>
          Les aides déjà vues (la visite guidée de bienvenue, les aides au premier usage, la carte
          qui invite à ajouter une photo de profil, celle qui invite à indiquer son anniversaire et
          celle qui invite à lier son compte Alumni à MiConnect), chacune avec son identifiant et la
          date, enregistrées sur votre compte pour qu'elles ne réapparaissent pas sur un autre
          appareil. La date de la première carte « photo de profil » sert aussi à ne vous la
          rappeler qu'une seule fois, 30 jours plus tard, si vous n'avez toujours pas de photo. Une
          copie est gardée sur l'appareil jusqu'à la suppression du compte ou la réinitialisation de
          l'appareil.
        </dd>
      </div>
      <div>
        <dt>Parties CanaQuiz</dt>
        <dd>
          Quand vous jouez à un quiz en direct : le pseudonyme que vous avez choisi, votre
          personnage, vos réponses, vos points et vos temps de réponse, visibles de l'animateur de
          la partie (qui peut masquer un pseudonyme ou une réponse saisie, ou vous retirer de la
          partie). Un invité qui rejoint avec un code n'a pas de compte. Les données de la partie
          sont supprimées 30 jours après sa fin, ou 30 jours après sa création si la partie n'a
          jamais été terminée. Quand vous créez un quiz, vous pouvez joindre une image à une
          question : elle est publique, montrée aux joueurs pendant la partie, et supprimée avec le
          quiz ou avec votre compte.
        </dd>
      </div>
      <div>
        <dt>Journal de diagnostic envoyé</dt>
        <dd>
          Seulement si vous appuyez sur « Envoyer mon journal à l'équipe » (Paramètres, À propos)
          puis confirmez : le journal technique de l'appareil (version de l'application, plateforme,
          dates et événements), déjà débarrassé de ce qu'il reconnaît comme un message, un nom, une
          adresse e-mail, un mot de passe, un code PIN ou une clé : le contenu de vos messages n'en
          fait jamais partie. Il est enregistré avec votre identifiant, la date d'envoi, la version
          de l'application et la plateforme. Seuls les administrateurs de la plateforme peuvent le
          lire ; il est supprimé automatiquement 30 jours après son envoi, et à la suppression de
          votre compte. Vous pouvez en envoyer cinq par jour au plus.
        </dd>
      </div>
      <div>
        <dt>Démineur</dt>
        <dd>
          Une partie « Libre » n'envoie rien. Pour une partie classée : la partie (sa grille, sa
          taille, ses dates et son état) et, si vous gagnez, votre temps, votre nombre de coups et
          le détail de chaque coup (ouverture ou drapeau, case et instant), conservé avec le score
          pour pouvoir rejouer la partie : tout membre connecté peut rejouer la partie qui figure au
          classement (votre meilleur temps), et seul vous, ou un administrateur, peut rejouer vos
          autres victoires. Les classements, général et par promo, montrent à chaque membre connecté
          le nom, le meilleur temps et le rang de chaque joueur classé ; le classement par promo
          montre aussi la promo (l'année d'entrée de votre cursus ; un compte sans cursus n'y figure
          pas). Votre profil affiche votre rang (badge « Démineur »). Pour la lutte contre la
          triche, une victoire classée garde aussi des mesures calculées à partir de ses coups
          (rythme, vitesse, part de drapeaux), si le plateau a été modifié par autre chose que le
          jeu, et avec quoi la partie a été jouée : le type de pointeur (souris, doigt, stylet ou
          plusieurs) et une classe d'appareil (application Android, iOS ou de bureau, navigateur sur
          téléphone ou sur ordinateur), jamais un identifiant ni un modèle d'appareil. Seuls les
          administrateurs de la plateforme les lisent, avec la part de vos parties classées
          commencées que vous avez gagnées, calculée à la lecture ; le pointeur et l'appareil ne
          servent jamais à refuser ni à signaler une victoire. Si vous perdez ou quittez une partie
          classée, votre téléphone en envoie un court résumé (durée, cases ouvertes, mines trouvées,
          drapeaux posés, jamais les coups), que vous seul voyez dans vos statistiques. La
          modération peut retirer un score ou exclure un joueur du classement ; l'exclusion garde
          son motif, l'administrateur qui l'a prononcée et sa date. Tout est supprimé avec votre
          compte.
        </dd>
      </div>
      <div>
        <dt>Signalement de violences sexistes et sexuelles</dt>
        <dd>
          Canari peut héberger un dispositif de signalement des violences sexistes et sexuelles, du
          harcèlement et des discriminations, dont les référents sont nommés dans l'application.
          Aucun n'est ouvert pour l'instant. Un signalement et la conversation qui le suit sont
          chiffrés sur votre appareil pour les seuls référents que vous gardez : Canari ne peut pas
          les lire. Vous pouvez signaler sans compte, ou depuis votre compte sans dire qui vous êtes
          : votre appareil passe alors par un canal qui n'envoie ni compte, ni cookie, ni
          identifiant, et les services de Canari ne gardent ni votre adresse IP ni l'heure précise.
          Si vous signez votre témoignage, les référents savent qu'il vient de vous. Le serveur
          garde le témoignage, la conversation et les pièces jointes sous forme chiffrée (les
          fichiers complétés jusqu'à une taille type), la semaine de chaque message et sa classe de
          taille, les appareils de référents qui peuvent le lire (et donc les référents que vous
          avez écartés), un identifiant de dossier et l'empreinte de votre code de suivi. Ce code
          n'est gardé ni par Canari ni sur votre téléphone : vous seul le détenez, et un code perdu
          ne peut pas être redonné. La liste signée de l'équipe désigne chaque référent par
          l'identifiant de son compte ; leurs notes sur un dossier sont chiffrées comme lui, et,
          s'ils l'activent, une notification sans contenu leur signale une nouvelle activité. La
          machine de l'École qui héberge Canari note encore, comme pour toute requête, l'adresse IP,
          l'heure et l'adresse de la page dans son journal (section 6) : nous demandons à l'École de
          ne plus le faire pour ces pages avant l'ouverture d'un dispositif réel. Le réseau d'où
          vous écrivez peut aussi garder votre adresse. La version web est servie par notre serveur
          ; l'application installée est plus sûre, et la page le dit. L'état de votre dossier (reçu,
          pris en charge, clos, retiré) est écrit dans le dossier lui-même, que les référents et
          vous lisez ; le serveur n'en garde que ce qui lui sert à agir, par semaine : son état, la
          semaine de clôture et la semaine de destruction prévue. Un dossier clos ou retiré est
          détruit par la machine cinq ans après sa clôture ou son retrait, et le dispositif peut
          fixer une autre durée, que vous voyez ; les référents ne peuvent que la prolonger, par une
          décision inscrite dans le dossier. Vous pouvez retirer votre signalement (les référents
          n'agissent plus, rien n'est effacé) ou demander l'effacement du dossier, qui a lieu au
          bout de quatorze jours, ou du délai que fixe le dispositif, et que vous pouvez annuler
          pendant ce délai, depuis n'importe quel appareil, avec votre code. Un référent ne peut
          exporter votre dossier en PDF qu'avec votre consentement, valable pour un seul export ; le
          fichier est fabriqué sur son téléphone, sans passer par notre serveur, et l'export est
          inscrit dans le dossier. Un effacement atteint la base de données en service, pas les
          sauvegardes, où la donnée peut subsister jusqu'à 14 jours, ni un PDF déjà exporté sur le
          téléphone d'un référent. Quand un dossier est détruit, le serveur ne garde de lui qu'un
          identifiant opaque, sans aucun contenu, jusqu'à ce que chaque téléphone de référent ait
          confirmé avoir supprimé sa copie ; il est alors effacé.
        </dd>
      </div>
      <div>
        <dt>Cotisations des anciennes bases (personnes sans compte)</dt>
        <dd>
          Pour permettre aux cotisants du BDE et du Cercle d'avant Canari de retrouver leur
          cotisation, Canari conserve une liste d'environ 1 400 personnes : nom, prénom, promotion
          et association. Une ligne est rattachée au compte à la première connexion de la personne.
        </dd>
      </div>
    </dl>
    <p>
      Canari ne collecte pas votre localisation, votre carnet d'adresses ni la liste de vos
      applications, et n'intègre aucun outil de publicité ou de mesure d'audience.
    </p>
  </section>

  <!-- 3 -->
  <section id="finalites">
    <h2>3. Finalités et bases légales</h2>
    <p>
      Chaque traitement repose sur une base légale de l'article 6 du RGPD. Le service que vous
      demandez en vous connectant est un contrat au sens du RGPD (article 6.1.b) : les conditions
      d'utilisation en fixent le contenu.
    </p>
    <div class="legal-table-wrap">
      <table class="legal-table">
        <thead>
          <tr>
            <th>Traitement</th>
            <th>Finalité</th>
            <th>Base légale</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Compte, profil, annuaire</td>
            <td>
              Vous reconnaître, vous permettre de trouver et d'être trouvé par tout membre connecté,
              grâce à l'annuaire des membres
            </td>
            <td>Exécution du service (6.1.b)</td>
          </tr>
          <tr>
            <td>Messagerie, communautés, salons</td>
            <td>
              Acheminer et synchroniser vos messages chiffrés entre vos appareils et vos contacts
            </td>
            <td>Exécution du service (6.1.b)</td>
          </tr>
          <tr>
            <td>Publications, réactions, CanaReels, agenda</td>
            <td>Diffuser ce que vous publiez à l'audience choisie</td>
            <td>Exécution du service (6.1.b)</td>
          </tr>
          <tr>
            <td>Notification « Nouvelles photos de toi » (MiGallery)</td>
            <td>
              Vous prévenir, par une phrase fixe, que de nouvelles photos vous concernent sur
              MiGallery
            </td>
            <td>
              Consentement (6.1.a) pour la notification elle-même : réglage activé par vous,
              désactivé par défaut, retirable en un geste dans Paramètres &gt; Notifications.
              Intérêt légitime (6.1.f) pour la transmission par MiGallery et la vérification par
              Canari des deux nombres (des nombres seuls, jetés dès leur réception, sans profil
              constitué). Intérêt légitime (6.1.f) aussi pour l'indicateur qui permet de vous
              proposer une seule fois d'activer la notification (l'identifiant du compte seul)
            </td>
          </tr>
          <tr>
            <td>Directs, chat et réactions</td>
            <td>
              Diffuser un direct aux membres autorisés et prévenir son public : pour le direct d'une
              association, chaque membre que ses règles ou son adhésion atteignent ; pour le direct
              d'un membre, ses abonnés acceptés ; conserver votre acceptation des règles du direct,
              condition pour en lancer un
            </td>
            <td>Exécution du service (6.1.b)</td>
          </tr>
          <tr>
            <td>Anniversaire</td>
            <td>
              Montrer la date à l'audience que vous avez choisie, marquer le jour d'un cercle festif
              et en prévenir vos abonnés acceptés qui peuvent voir la date
            </td>
            <td>Exécution du service (6.1.b) ; facultatif, retirable à tout moment</td>
          </tr>
          <tr>
            <td>Appels audio</td>
            <td>Établir un appel chiffré entre deux membres d'une conversation</td>
            <td>Exécution du service (6.1.b)</td>
          </tr>
          <tr>
            <td>Notifications push</td>
            <td>Vous prévenir d'un message, d'une activité ou d'un appel</td>
            <td>Exécution du service (6.1.b) ; désactivables depuis l'appareil</td>
          </tr>
          <tr>
            <td>Associations, cotisations, formulaires, paiements</td>
            <td>Gérer vos adhésions, vos inscriptions et vos achats auprès des associations</td>
            <td>
              Exécution du service (6.1.b) ; conservation des pièces comptables : obligation légale
              (6.1.c)
            </td>
          </tr>
          <tr>
            <td>Réservations</td>
            <td>Réserver une salle, un objet ou un rendez-vous auprès d'un organisateur</td>
            <td>Exécution du service (6.1.b)</td>
          </tr>
          <tr>
            <td>Aperçus de liens et vérification Safe Browsing</td>
            <td>Afficher un aperçu ; vous avertir avant d'ouvrir un lien dangereux</td>
            <td>Intérêt légitime (6.1.f) : protéger les membres contre l'hameçonnage</td>
          </tr>
          <tr>
            <td>Signalements, blocages, modération</td>
            <td>Faire respecter les conditions d'utilisation, y compris pendant les directs</td>
            <td>Intérêt légitime (6.1.f) : la sécurité de la communauté</td>
          </tr>
          <tr>
            <td>Journaux techniques, sécurité des sessions</td>
            <td>Détecter les abus, diagnostiquer les pannes</td>
            <td>Intérêt légitime (6.1.f) : la sécurité du service</td>
          </tr>
          <tr>
            <td>Cotisations des anciennes bases</td>
            <td>Rendre aux anciens cotisants la cotisation déjà payée</td>
            <td>Intérêt légitime (6.1.f) des associations et des cotisants</td>
          </tr>
          <tr>
            <td>Environnement de test</td>
            <td>Vérifier une nouvelle version avant sa mise en production (section 8)</td>
            <td>Intérêt légitime (6.1.f) : la fiabilité du service</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p>
      Les données de profil transmises par MiConnect sont nécessaires à l'ouverture du compte : sans
      elles, le service ne peut pas être fourni. Canari ne prend aucune décision automatisée
      produisant des effets juridiques à votre égard. Vos données ne sont ni vendues, ni louées, ni
      utilisées à des fins publicitaires. Vous pouvez vous opposer à un traitement fondé sur
      l'intérêt légitime (section 10).
    </p>
  </section>

  <!-- 4 -->
  <section id="tiers">
    <h2>4. Destinataires et sous-traitants</h2>
    <p>
      À l'intérieur de Canari, vos données sont visibles des membres selon ce que vous partagez, et
      des responsables d'une association pour ce qui la concerne (membres, réponses à ses
      formulaires, achats). Hors de Canari, seuls les destinataires suivants reçoivent des données,
      chacun pour sa mission :
    </p>
    <ul class="legal-terms">
      <li>
        <p class="legal-block-title">
          Google Firebase Cloud Messaging et Apple Push Notification service
        </p>
        <p>
          Acheminent les notifications vers votre téléphone (Google LLC et Apple Inc., États-Unis).
          <!-- Every push is a wake since 2026-12-24 (content-free push, section 12): the policy
               says so as a fixed sentence, no longer read from the estate (`push.mode`). -->
          {m.legal_privacy_push_wake_google()}
          {m.legal_privacy_push_wake_apple()}
        </p>
      </li>
      <li>
        <p class="legal-block-title">Lydia - paiements (« Paiement Canari »)</p>
        <p>
          Prestataire de paiement français. Il reçoit le montant, le nom des produits et l'adresse
          e-mail que vous saisissez pour recevoir la demande de paiement ; cette adresse n'est pas
          conservée par Canari. Vos coordonnées bancaires sont traitées uniquement par Lydia. Pour
          le Responsable du compte Lydia d'une association, il reçoit aussi son numéro de téléphone,
          afin de l'ajouter comme caissier de ce compte. Pour un remboursement, il reçoit la
          référence du paiement et le montant remboursé, et rend l'argent sur le moyen de paiement
          utilisé.
        </p>
      </li>
      <li>
        <p class="legal-block-title">Google Safe Browsing</p>
        <p>
          Quand vous ouvrez un lien, votre appareil calcule l'empreinte de son adresse et n'envoie à
          notre serveur que les quatre premiers octets de cette empreinte ; notre serveur les
          transmet à Google (Google LLC, États-Unis), qui répond par les empreintes complètes qu'il
          connaît pour ces débuts, et c'est votre appareil qui compare. Ni notre serveur ni Google
          ne reçoivent l'adresse du lien : notre serveur ne peut pas la lire, il voit jusqu'à 30
          courts débuts d'empreinte (quatre octets chacun) par vérification, et aucune donnée vous
          identifiant n'accompagne la demande à Google. Les versions de l'application antérieures à
          la 1.12.6 envoient encore l'adresse complète.
        </p>
      </li>
      <li>
        <p class="legal-block-title">KLIPY - recherche de GIF</p>
        <p>
          Quand vous cherchez un GIF, votre recherche passe par notre serveur, qui l'envoie à KLIPY
          sans aucune donnée vous identifiant. Les GIF de KLIPY eux-mêmes - dans le sélecteur, dans
          les conversations et dans les commentaires - sont aussi chargés par notre serveur : KLIPY
          voit la recherche et l'adresse de notre serveur, jamais votre adresse IP ni votre compte.
          L'adresse complète d'un GIF ainsi relayé figure dans les journaux techniques de notre
          serveur web et de Cloudflare. Un GIF venant d'un autre site (lien collé) est chargé
          directement depuis ce site par votre appareil. Une version de l'application antérieure à
          celle qui contient ce relais charge encore les GIF directement chez KLIPY, avec l'adresse
          IP de votre appareil, jusqu'à sa mise à jour.
        </p>
      </li>
      <li>
        <p class="legal-block-title">Gravatar - photos des expéditeurs de mail</p>
        <p>
          Dans l'onglet Mail, pour un expéditeur extérieur à l'École (jamais pour une adresse
          etu.emse.fr ou emse.fr), notre serveur demande à Gravatar (Automattic Inc., États-Unis) la
          photo associée à son adresse. Gravatar reçoit l'empreinte SHA-256 de l'adresse de
          l'expéditeur et l'adresse de notre serveur, jamais votre adresse IP, votre compte ni le
          moment où vous lisez le mail ; notre serveur garde sa réponse 24 heures, de sorte qu'une
          même adresse lui est en général demandée une fois par jour. Une empreinte n'est pas une
          adresse, mais quelqu'un qui devine l'adresse peut la reconnaître : Gravatar voit donc les
          empreintes des expéditeurs demandés. C'est le compromis que nous avons choisi pour
          afficher ces photos ; le réglage « Photos Gravatar des expéditeurs » le coupe, et plus
          aucune empreinte ne quitte alors votre appareil. Base légale : notre intérêt légitime à
          rendre la messagerie pratique.
        </p>
      </li>
      <li>
        <p class="legal-block-title">Cloudflare</p>
        <p>
          Les anciens noms de domaine encore utilisés par d'anciennes versions de l'application
          (canari-emse.fr et dev.canari-emse.fr) passent par Cloudflare (Cloudflare Inc.,
          États-Unis), qui voit alors les requêtes, votre adresse IP et les données transmises hors
          contenu chiffré. Le nom principal, canari.emse.fr, ne passe pas par Cloudflare.
        </p>
        <p>
          Pour les appels, Cloudflare (Cloudflare Inc., États-Unis) fournit aussi des serveurs de
          connexion (STUN) et un relais (TURN). Une fois un appel décroché, chaque appareil les
          contacte pour établir la connexion : Cloudflare voit alors son adresse IP et l'heure.
          Quand les deux appareils ne peuvent pas se joindre directement, le son passe par ce
          relais, qui voit aussi l'adresse IP de l'autre appareil, la durée et le volume échangé,
          mais jamais le son, chiffré de bout en bout. Notre serveur obtient pour chaque appel un
          accès temporaire au relais sans transmettre à Cloudflare aucun identifiant de compte.
        </p>
      </li>
      <li>
        <p class="legal-block-title">Services de l'écosystème</p>
        <p>
          <strong>MiConnect</strong> (connexion) transmet votre profil à Canari.
          <strong>MiGallery</strong> (association MiTV) fournit les photos de profil et, si vous
          avez activé la notification « Nouvelles photos de toi », envoie à Canari deux nombres vous
          concernant (nouvelles photos, photos à confirmer), sans photo ni donnée de visage.
          <strong>Le Cercle</strong> reçoit, pour un rechargement de votre solde au bar,
          l'identifiant du compte, le montant et la référence du paiement.
        </p>
      </li>
      <li>
        <p class="legal-block-title">Hébergement</p>
        <p>
          La direction des systèmes d'information (DSI) de l'École, qui administre le serveur
          partagé sur lequel Canari est installé (section 8).
        </p>
      </li>
    </ul>
  </section>

  <!-- 5 -->
  <section id="transferts">
    <h2>5. Transferts hors de l'Union européenne</h2>
    <p>
      Les serveurs de Canari sont en France. Les destinataires américains de la section 4 (Google,
      Apple, Cloudflare), KLIPY et Gravatar (Automattic) peuvent traiter les données qu'ils
      reçoivent hors de l'Union européenne. Les garanties qui encadrent chacun de ces transferts
      (cadre de protection des données UE-États-Unis ou clauses contractuelles types de la
      Commission européenne) sont en cours de vérification auprès de chaque prestataire ; cette
      section sera complétée dès qu'elles seront documentées. Vous pouvez en demander l'état à
      l'adresse de contact.
    </p>
  </section>

  <!-- 6 -->
  <section id="retention">
    <h2>6. Durées de conservation</h2>
    <p>{m.legal_privacy_retention_settings_note()}</p>
    {#if retention.source === 'defaults'}
      <p role="status"><strong>{m.legal_privacy_retention_defaults_notice()}</strong></p>
    {:else if retention.source === 'cached'}
      <p role="status">
        <strong>{m.legal_privacy_retention_cached_notice({ date: readOn })}</strong>
      </p>
    {/if}
    <div class="legal-table-wrap">
      <table class="legal-table">
        <thead>
          <tr>
            <th>Données</th>
            <th>Durée</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Compte et profil</td>
            <td>
              Tant que le compte existe ; supprimés à la suppression du compte (une nouvelle
              connexion recrée un compte)
            </td>
          </tr>
          <tr>
            <td>
              Aides déjà vues (visite guidée, aides au premier usage, cartes photo de profil,
              anniversaire et lien Alumni)
            </td>
            <td>
              Tant que le compte existe ; supprimée à la suppression du compte. La copie sur
              l'appareil y reste jusqu'à la suppression du compte ou la réinitialisation de
              l'appareil
            </td>
          </tr>
          <tr>
            <td>Parties CanaQuiz (pseudonyme, personnage, réponses, points)</td>
            <td>
              30 jours après la fin de la partie (après sa création si elle n'a jamais été
              terminée), puis supprimées automatiquement
            </td>
          </tr>
          <tr>
            <td>Images jointes aux questions d'un quiz CanaQuiz</td>
            <td>Jusqu'à la suppression du quiz ou de l'image, ou celle du compte de son auteur</td>
          </tr>
          <tr>
            <td>Journal de diagnostic envoyé à l'équipe</td>
            <td>
              30 jours après l'envoi, puis supprimé automatiquement ; supprimé aussi à la
              suppression du compte
            </td>
          </tr>
          <tr>
            <td>Sessions de connexion, et leur clé de restauration sur Android</td>
            <td>30 jours sans utilisation ; la clé disparaît avec sa session</td>
          </tr>
          <tr>
            <td>Présence en ligne</td>
            <td>Effacée à la déconnexion de l'appareil, 90 secondes au plus après</td>
          </tr>
          <tr>
            <td>
              Statistiques d'utilisation : compteurs qui reçoivent une empreinte du compte calculée
              avec une clé secrète
            </td>
            <td>
              40 jours (30 pour ceux d'une heure) ; les chiffres d'ensemble qui en sont tirés, sans
              limite
            </td>
          </tr>
          <tr>
            <td>Messages privés en attente de remise (chiffrés)</td>
            <td>Supprimés dès la remise à l'appareil, 90 jours au plus</td>
          </tr>
          <tr>
            <td>Historique chiffré d'une conversation sur le serveur</td>
            <td>90 jours au plus</td>
          </tr>
          <tr>
            <td>Trace d'un message privé envoyé (expéditeur, appareil, identifiant aléatoire)</td>
            <td>90 jours au plus ; avant, avec la conversation ou le compte de l'expéditeur</td>
          </tr>
          <tr>
            <td>Heure du dernier message d'une conversation (sans contenu ni auteur)</td>
            <td>90 jours au plus ; avant, avec la conversation</td>
          </tr>
          <tr>
            <td>Messages de salon (chiffrés)</td>
            <td>
              {durationLabel(retention.days.channelMessageDays)}, sauf messages épinglés ; ou
              jusqu'à leur suppression
            </td>
          </tr>
          <tr>
            <td>Trace d'un message de salon supprimé (auteur, identifiant aléatoire)</td>
            <td>
              {durationLabel(retention.days.channelTombstoneDays)} après la suppression du message ;
              avant, avec le salon ou le compte de l'auteur
            </td>
          </tr>
          <tr>
            <td>Fichiers envoyés dans une conversation (chiffrés)</td>
            <td>
              {durationLabel(retention.days.idleFileDays)} sans consultation, chaque ouverture
              remettant le délai à zéro. Supprimer un message ou quitter une conversation n'efface
              pas le fichier aussitôt : il est effacé après ce délai sans consultation. Les fichiers
              envoyés avant octobre 2026, ou par une version de l'application antérieure, sont
              gardés tant qu'un passage de classement n'a pas eu lieu ; ensuite, la même règle
              s'applique. CanaReels de conversation :
              {durationLabel(retention.days.chatReelDays)} après l'envoi. Un CanaReel (de
              conversation, ou envoyé au fil et pas encore publié) supprimé à la fin de son délai
              laisse une trace sans contenu qui nomme son auteur, pour lui dire de l'envoyer à
              nouveau, gardée {durationLabel(retention.days.mediaTombstoneDays)} après la
              suppression (une trace déjà enregistrée garde la durée en vigueur à sa suppression,
              même si cette durée est abaissée ensuite) ; elle est effacée avec le compte. Quand un
              compte est supprimé, une empreinte de son identifiant calculée avec une clé secrète
              (HMAC) est gardée un jour avec l'heure de la suppression : c'est une donnée
              pseudonyme, qui sert à refuser un envoi de fichier commencé avant la suppression et
              qui se terminerait après. Passé ce jour, il n'en reste qu'une marque d'effacement sans
              l'heure, supprimée 7 jours plus tard.
            </td>
          </tr>
          <tr>
            <td>Publications, commentaires, médias des publications</td>
            <td>
              Les textes et commentaires : jusqu'à leur suppression ou celle du compte. Les médias
              d'une publication supprimée sont libérés à sa suppression, puis effacés après
              {durationLabel(retention.days.idleFileDays)}
              sans consultation. Cette libération est faite au mieux : si elle échoue, le fichier
              est gardé plus longtemps. CanaReels du fil :
              {durationLabel(retention.days.reelDays)} après leur publication
            </td>
          </tr>
          <tr>
            <td>
              Rediffusion d'un direct d'au moins 30 secondes : ses 3 dernières heures de vidéo au
              plus, son image d'aperçu, son titre, ses commentaires et réactions
            </td>
            <td>
              {durationLabel(retention.days.liveReplayDays)} après la fin du direct, puis supprimée
              avec sa vidéo (environ une heure plus tard) ; avant, à sa suppression par vous, par
              l'association ou par la modération, à une coupure du direct, ou quand l'ensemble des
              rediffusions dépasse 20 Go (la plus ancienne d'abord). Sa vidéo n'est jamais dans les
              sauvegardes
            </td>
          </tr>
          <tr>
            <td>
              Démineur : parties classées, résumés des parties perdues, scores, exclusions du
              classement
            </td>
            <td>
              Jusqu'à la suppression du compte ; un score retiré par la modération est supprimé
            </td>
          </tr>
          <tr>
            <td>
              Direct : vidéo chiffrée, image d'aperçu chiffrée, titre, chat, réactions, spectateurs
              retirés
            </td>
            <td>
              L'image d'aperçu est remplacée environ toutes les 16 secondes, et la précédente est
              conservée jusqu'au remplacement suivant : une image d'aperçu vit donc environ 32
              secondes. Avec une rediffusion, les réactions sont supprimées quand elle est publiée,
              peu après la fin du direct (le chat aussi, sauf s'il est conservé avec la rediffusion
              : il est alors supprimé avec elle, section Directs), et la vidéo et la dernière image
              d'aperçu sont gardées avec elle (ligne précédente), tout comme la fiche du direct
              (titre, personne qui diffuse, association, heures) et la liste des spectateurs
              retirés, jusqu'à la suppression de la rediffusion. Un direct sans rediffusion est
              entièrement supprimé à sa fin (par vous, après 60 secondes sans vidéo, par une coupure
              de la modération ou à la suppression de votre compte). Après une coupure, la vidéo est
              supprimée aussitôt ; après la suppression du compte, dans les 30 secondes ; à une
              autre fin, elle l'est une fois que les derniers spectateurs ont fini de la recevoir,
              en principe dans la minute. Une suppression qui échoue est reprise toutes les 30
              secondes. Un segment mis en cache par notre serveur web ou par l'appareil d'un
              spectateur : deux minutes au plus après sa dernière lecture
            </td>
          </tr>
          <tr>
            <td>Place de spectateur (votre compte, l'heure de votre dernière lecture)</td>
            <td>
              Effacée quand vous quittez le direct, 30 secondes au plus après votre dernière
              lecture, et à la fin du direct
            </td>
          </tr>
          <tr>
            <td>Heure de chaque démarrage d'un direct</td>
            <td>Une heure</td>
          </tr>
          <tr>
            <td>Message du chat d'un direct signalé</td>
            <td>
              Jusqu'au traitement du signalement, 90 jours au plus, y compris si son auteur supprime
              son compte entre-temps (le message est alors détaché du compte)
            </td>
          </tr>
          <tr>
            <td>Coupure d'un direct par la modération</td>
            <td>
              {durationLabel(retention.days.liveCutDays)} ; elle compte dans les sanctions des
              conditions d'utilisation pendant 90 jours
            </td>
          </tr>
          <tr>
            <td>Retrait du droit de lancer un direct</td>
            <td>Jusqu'à ce que la modération le lève, ou jusqu'à la suppression du compte</td>
          </tr>
          <tr>
            <td>Acceptation des règles du direct</td>
            <td>Tant que le compte existe</td>
          </tr>
          <tr>
            <td>Abonnements et demandes d'abonnement</td>
            <td>
              Une demande : jusqu'à sa réponse (un refus la supprime), son retrait, un blocage (elle
              est aussitôt masquée, puis supprimée) ou la suppression d'un des deux comptes ; un
              abonnement : jusqu'à son retrait par l'un ou l'autre, un blocage (il est aussitôt
              masqué, puis supprimé) ou la suppression d'un des deux comptes ; la trace qu'une
              notification a été envoyée : jusqu'à la suppression d'un des deux comptes
            </td>
          </tr>
          <tr>
            <td>Anniversaire</td>
            <td>
              La date, qui la voit et le dernier jour où vos abonnés ont été prévenus : jusqu'à ce
              que vous la retiriez (aussitôt supprimés) ou la suppression du compte ; le moment où
              une date a été enregistrée (sans la date) : 30 jours ; après un retrait qui suit une
              notification, la date « pas de notification avant le » : jusqu'à ce jour, au plus 300
              jours après cette notification ; les deux sont supprimés à la suppression du compte
            </td>
          </tr>
          <tr>
            <td>Republications par les membres</td>
            <td>
              Jusqu'à ce que vous la retiriez, que l'auteur retire son accord, que la publication
              soit masquée par la modération ou supprimée, qu'un blocage intervienne entre vous et
              l'auteur, ou que l'un des deux comptes soit supprimé ; le réglage d'accord : tant que
              le compte existe
            </td>
          </tr>
          <tr>
            <td>Lecteurs nommés</td>
            <td>
              L'accès : jusqu'à son retrait par un administrateur ou la suppression du compte de la
              personne nommée (les lignes d'accès sont alors supprimées) ; le journal des octrois et
              retraits : conservé sans limite de durée, sans le nom de la personne ni celui de
              l'administrateur après la suppression de leur compte (restent le campus, la formation,
              l'action et la date)
            </td>
          </tr>
          <tr>
            <td>Documents d'une association</td>
            <td>
              Tant que l'association les conserve, y compris après la suppression du compte qui les
              a déposés
            </td>
          </tr>
          <tr>
            <td>Fichiers déposés dans un formulaire</td>
            <td>
              1 à 30 jours selon le formulaire (7 jours par défaut), puis jusqu'à 2 mois environ
              dans les sauvegardes
            </td>
          </tr>
          <tr>
            <td>
              Réponses aux formulaires, y compris le nom, le prénom et l'adresse e-mail qu'un
              formulaire public a demandés à une personne sans compte
            </td>
            <td>Aucune durée n'est encore fixée : elle est en cours de définition</td>
          </tr>
          <tr>
            <td>
              Empreinte (HMAC) du réseau d'une réponse payante sans compte (adresse IPv4 ou préfixe
              /64 IPv6, jamais l'adresse elle-même)
            </td>
            <td>
              Tant que la réponse attend son paiement (30 minutes en ligne, jusqu'à l'échéance fixée
              pour un paiement sur place), puis effacée dans les cinq minutes
            </td>
          </tr>
          <tr>
            <td>Réponses et fichiers d'une réservation</td>
            <td>
              Supprimés automatiquement N jours après la fin du créneau (N est choisi par
              l'organisateur, entre 1 et 30 jours, 7 par défaut, et indiqué sous chaque question «
              fichier ») ; un fichier envoyé sans réservation est supprimé après un jour ; les
              fichiers subsistent ensuite jusqu'à 2 mois environ dans les sauvegardes
            </td>
          </tr>
          <tr>
            <td>Réservations (créneau, nom affiché, participants)</td>
            <td>Supprimées {durationLabel(retention.days.bookingDays)} après la fin du créneau</td>
          </tr>
          <tr>
            <td>Jeton de notification</td>
            <td>
              Supprimé à la déconnexion ou à la suppression du compte ; 90 jours au plus sans
              renouvellement
            </td>
          </tr>
          <tr>
            <td>État d'un appel sur le serveur (conversation, appelant, appareils, heure)</td>
            <td>
              4 heures au plus après le début de l'appel ; les journaux techniques en gardent la
              trace selon la ligne « Journaux techniques » ci-dessous
            </td>
          </tr>
          <tr>
            <td>Notifications dans l'application</td>
            <td>{durationLabel(retention.days.notificationDays)}</td>
          </tr>
          <tr>
            <td>Réglage de la cloche d'un compte (« Lives seulement » ou « Rien »)</td>
            <td>
              Jusqu'à ce que vous le remettiez sur « Publications et lives », que vous suiviez à
              nouveau ce compte, ou à la suppression de votre compte, de celui de la personne ou de
              l'association
            </td>
          </tr>
          <tr>
            <td>Ouvertures à vous signaler (« Me prévenir », associations suivies)</td>
            <td>
              {durationLabel(retention.days.openingReminderDays)} après l'ouverture, ou dès que vous
              appuyez sur « Ne plus me prévenir », ou à la suppression de votre compte
            </td>
          </tr>
          <tr>
            <td>Signalements</td>
            <td>{durationLabel(retention.days.handledReportDays)} après leur traitement</td>
          </tr>
          <tr>
            <td>Texte d'un pseudo de communauté signalé (porté par le signalement)</td>
            <td>
              Jusqu'au traitement du signalement, ou jusqu'à ce que ce pseudo soit modifié ou effacé
            </td>
          </tr>
          <tr>
            <td>Journal des actes de modération</td>
            <td>90 jours après l'acte ; votre nom en sort à la suppression de votre compte</td>
          </tr>
          <tr>
            <td>Bio effacée par la modération (texte effacé, motif, fonction de l'auteur)</td>
            <td>
              Texte effacé : 90 jours. Trace de l'acte (auteur, fonction, motif, date) : aussi
              longtemps que votre compte, supprimée avec lui
            </td>
          </tr>
          <tr>
            <td>Achats, paiements et remboursements</td>
            <td>
              Conservés pour la comptabilité des associations ; détachés de votre compte à sa
              suppression (un remboursement est conservé aussi longtemps que le paiement qu'il
              rembourse). Lydia conserve ses propres données selon sa politique.
            </td>
          </tr>
          <tr>
            <td>Dossiers de signalement (violences sexistes et sexuelles)</td>
            <td>
              Cinq ans après la clôture ou le retrait du dossier, durée que chaque dispositif peut
              modifier et que les référents peuvent seulement prolonger, par une décision inscrite
              dans le dossier ; quatorze jours après une demande d'effacement, délai que chaque
              dispositif peut modifier et que la personne peut annuler
            </td>
          </tr>
          <tr>
            <td>Notification « Nouvelles photos de toi » (MiGallery)</td>
            <td>
              Les nombres reçus de MiGallery ne sont pas conservés. Reçu d'envoi (sans personne) :
              90 jours. Ligne d'attente (identifiant du compte, uniquement si vous avez activé la
              notification) : supprimée une fois la notification remise, ou, à défaut, au bout de 90
              jours, et à l'effacement du compte. Indicateur de l'invitation (identifiant du compte,
              date de votre réponse, rien d'autre) : conservé jusqu'à l'effacement du compte, pour
              ne jamais vous reproposer l'activation
            </td>
          </tr>
          <tr>
            <td>Journaux techniques (IP, date, requête)</td>
            <td>
              90 jours au plus ; cette limite est en cours de mise en place sur l'ensemble des
              journaux
            </td>
          </tr>
          <tr>
            <td>Cotisations des anciennes bases</td>
            <td>
              Conservées sans date de fin pour l'instant, le temps que les anciens cotisants
              puissent les récupérer ; cette durée est en cours de réexamen
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="legal-note">
      <p class="legal-callout-title">Sauvegardes</p>
      <p>
        La base de données est sauvegardée chaque nuit et chaque sauvegarde est gardée 14 jours :
        une donnée supprimée peut donc subsister jusqu'à 14 jours dans les sauvegardes, puis
        disparaît. Les fichiers sont sauvegardés à part, dans un dépôt chiffré, avec des copies
        quotidiennes (14 jours) et hebdomadaires (8 semaines) : un fichier effacé du serveur
        disparaît des sauvegardes au bout d'<strong>environ 2 mois</strong>. La plupart des fichiers
        sont chiffrés sur votre appareil avant l'envoi (pour une publication ou un document
        d'association, avec une clé que le serveur conserve) ; les fichiers déposés dans un
        formulaire et les logos des associations ne le sont pas. Un direct ou une rediffusion qui
        existe au moment d'une sauvegarde nocturne peut y laisser ses lignes de base de données
        (dont le chat chiffré et la clé du direct, elle-même chiffrée par un secret du serveur qui
        n'est pas dans la base), pour les durées ci-dessus : une rediffusion supprimée peut ainsi
        subsister jusqu'à 14 jours dans les sauvegardes de la base, sous la forme de sa publication
        (titre, auteur, durée, commentaires), jamais de ses images ni de son son. Les images et le
        son des directs et des rediffusions ne sont jamais sauvegardés. Une sauvegarde n'est relue
        que pour restaurer le service, ou chaque nuit pour vérifier automatiquement qu'elle se
        restaure : elle est alors déchargée dans une base jetable, sans réseau, supprimée aussitôt,
        et aucune donnée n'en sort. La copie de la base envoyée hors du serveur de production est
        chiffrée ; celle gardée sur le serveur ne l'est pas.
      </p>
    </div>
  </section>

  <!-- 7 -->
  <section id="local">
    <h2>7. Cookies et stockage local</h2>
    <p>
      Canari n'utilise aucun cookie publicitaire ni de mesure d'audience. Ce qu'il enregistre dans
      votre navigateur ou sur votre appareil sert au fonctionnement du service, à une exception
      près, signalée dans le tableau :
    </p>
    <div class="legal-table-wrap">
      <table class="legal-table">
        <thead>
          <tr>
            <th>Élément</th>
            <th>Rôle</th>
            <th>Durée</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Cookie <code>canari_refresh</code> (inaccessible au code de la page)</td>
            <td>Garder votre session ouverte</td>
            <td>30 jours</td>
          </tr>
          <tr>
            <td>Cookie <code>canari_ws_token</code></td>
            <td>Authentifier la connexion temps réel</td>
            <td>Fermeture du navigateur ; jeton valable 1 heure</td>
          </tr>
          <tr>
            <td>Cookie <code>canari_adminer</code> (administrateurs seulement)</td>
            <td>Accès à l'outil d'administration de la base</td>
            <td>Session</td>
          </tr>
          <tr>
            <td>Base locale de l'application (IndexedDB, SQLite sur mobile)</td>
            <td>
              Vos messages, l'état de chiffrement et la file d'envoi, chiffrés par une clé protégée
              par votre code PIN ; la liste des conversations (noms, dates) n'est pas chiffrée
            </td>
            <td>
              Sur l'appareil, jusqu'à l'effacement des données de l'application ou sa
              désinstallation
            </td>
          </tr>
          <tr>
            <td>
              Copie des fichiers déjà ouverts et des logos d'association (stockage du navigateur)
            </td>
            <td>
              Les fichiers restent chiffrés ; la copie évite de les télécharger à nouveau. Sa taille
              est plafonnée (500 Mo par défaut, réglable dans Paramètres) et les logos sont limités
              à 200. Elle est vidée à la suppression du compte et à la révocation de l'appareil
              quand aucun autre compte n'y est installé, et sur demande dans les Paramètres
            </td>
            <td>Jusqu'au plafond, à la suppression du compte ou à la révocation de l'appareil</td>
          </tr>
          <tr>
            <td>Préférences et brouillons (stockage local)</td>
            <td>
              Thème, émojis récents, identifiant de l'appareil, visite guidée déjà vue. Ce que vous
              êtes en train de saisir (réponses à un formulaire, publication, commentaire, bio,
              textes d'une association) est gardé sur l'appareil jusqu'à son envoi ; les réponses à
              un formulaire et le mail en cours d'écriture y sont chiffrés avec la clé de l'appareil
              (le mail est rattaché à sa boîte et survit à une coupure du service Mail côté serveur)
            </td>
            <td>
              Jusqu'à l'envoi, puis effacés ; tout est effacé à la déconnexion et à la suppression
              du compte
            </td>
          </tr>
          <tr>
            <td>Raccourcis de conversation (application Android)</td>
            <td>
              Les noms de vos conversations récentes, et leur identifiant interne, sont confiés au
              système Android pour les proposer dans son menu Partager (désactivable dans Paramètres
              &gt; Préférences) ; les notifications de message y confient aussi le nom et la photo
              de la conversation. Le système et l'écran d'accueil peuvent donc les afficher
            </td>
            <td>
              Effacés à la déconnexion (les suggestions aussi à la désactivation du réglage) ou à la
              désinstallation. Un raccourci que vous avez épinglé sur l'écran d'accueil ne peut pas
              être retiré par l'application : il est désactivé, et c'est le lanceur qui décide s'il
              reste affiché
            </td>
          </tr>
          <tr>
            <td>Suggestions de partage et notifications de message (application iPhone)</td>
            <td>
              Les noms de vos conversations récentes, et leur identifiant interne, sont confiés à
              iOS pour les proposer dans son menu Partager - jamais le contenu d'un message. iOS
              peut aussi afficher ces noms dans les suggestions de Siri : Spotlight, le widget de
              suggestions et, selon vos réglages iOS, l'écran verrouillé. Activé par défaut,
              désactivable dans Paramètres &gt; Préférences &gt; Suggestions dans le partage. Chaque
              notification de message confie aussi à iOS le nom et la photo de son expéditeur,
              l'identifiant de la conversation et, pour un groupe, son nom - jamais le contenu du
              message - pour l'afficher avec la photo de l'expéditeur et la laisser passer un mode
              Concentration si vous l'y autorisez ; iOS peut ensuite les suggérer de la même façon.
              Le réglage « Suggestions dans le partage » ne concerne que le menu Partager : il
              n'empêche pas cette transmission, comme sur Android. Rien de cela n'est envoyé à nos
              serveurs
            </td>
            <td>
              Effacés à la déconnexion ; les suggestions de partage aussi à la désactivation du
              réglage, pas les données des notifications de message
            </td>
          </tr>
          <tr>
            <td>Publications déjà affichées (application et navigateur)</td>
            <td>
              Les identifiants des publications que Canari a affichées sur cet appareil, avec leur
              date de publication, pour ne pas vous suggérer par une notification de tendance une
              publication que vous avez déjà vue. Y est jointe, pour chaque notification de tendance
              de votre cloche, la décision prise sur l'appareil (masquée ou non) avec la date de la
              notification, pour qu'une notification masquée ne réapparaisse pas et qu'une
              notification déjà vue ne disparaisse pas. Ces listes restent sur l'appareil : rien
              n'en est envoyé à nos serveurs, et une publication vue sur un autre appareil n'y est
              pas reconnue
            </td>
            <td>
              Publications : environ 25 heures après leur publication, 500 au plus (la copie de
              l'application et du navigateur peut les garder jusqu'à la prochaine mise à jour de vos
              notifications par l'application) ; décisions sur les notifications : tant que
              celles-ci peuvent figurer dans votre cloche (90 jours). Effacées à la déconnexion, à
              la suppression du compte, à l'effacement des données de l'application ou à sa
              désinstallation
            </td>
          </tr>
          <tr>
            <td>Identifiant aléatoire <code>klipy_cid</code></td>
            <td>
              Créé par les versions de l'application antérieures à octobre 2026, qui l'envoyaient à
              KLIPY avec les recherches de GIF (section 4). La version actuelle ne l'utilise plus et
              l'efface au démarrage
            </td>
            <td>Jusqu'au premier démarrage d'une version à jour</td>
          </tr>
          <tr>
            <td>Journal de l'application</td>
            <td>
              Diagnostic ; expurgé des jetons et adresses, il ne quitte l'appareil que si vous
              l'exportez
            </td>
            <td>2 Mo, les lignes les plus anciennes sont effacées</td>
          </tr>
          <tr>
            <td>Trousseau sécurisé du téléphone</td>
            <td>La clé de votre appareil</td>
            <td>Jusqu'à la désinstallation</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <!-- 8 -->
  <section id="stockage">
    <h2>8. Hébergement et sécurité</h2>
    <dl class="legal-terms">
      <div>
        <dt>Hébergement</dt>
        <dd>
          Canari fonctionne sur un serveur partagé de l'École des Mines de Saint-Étienne, en France,
          administré avec la DSI de l'École. Les sauvegardes sont copiées sur une seconde machine de
          l'École. Les anciens noms de domaine passent encore par Cloudflare (section 4), de même
          que les appels audio dans la mesure décrite en sections 2 et 4.
        </dd>
      </div>
      <div>
        <dt>Environnement de test</dt>
        <dd>
          Une version de test (dev.canari-emse.fr), sur le même serveur, sert à vérifier chaque
          nouvelle version avant sa diffusion. Elle ne contient aucune donnée de la production : des
          personnes et des associations fictives, et ce que les testeurs y créent eux-mêmes. Seuls
          les comptes MiConnect peuvent s'y connecter.
        </dd>
      </div>
      <div>
        <dt>Chiffrement de bout en bout</dt>
        <dd>
          Les messages, les fichiers et les réactions des conversations sont chiffrés sur votre
          appareil. Le serveur ne détient aucune clé permettant de les lire, et ne lit pas l'émoji
          d'une réaction : la notification que reçoit l'auteur d'un message ne passe par Google ou
          Apple qu'avec un numéro d'enveloppe. Il en va de même du son des appels audio, chiffré
          entre les deux appareils. Les directs, eux, ne sont pas chiffrés de bout en bout (section
          2), pas plus que les publications, les réponses aux formulaires, les documents des
          associations ou, pour l'instant, les noms des communautés. La page
          <a href="/legal/ce-que-voit-le-serveur">Ce que voit le serveur</a>
          dit, en mots simples, ce qui est chiffré de bout en bout et ce qui ne l'est pas.
        </dd>
      </div>
      <div>
        <dt>Sessions</dt>
        <dd>
          Le jeton d'accès vit en mémoire et expire au bout d'une heure ; le jeton qui renouvelle la
          session est conservé dans un cookie inaccessible au code de la page (ou dans le stockage
          de l'application sur iPhone, Mac et Linux). Sur Android, l'application crée une clé de
          restauration que le système du téléphone sauvegarde avec votre sauvegarde Google : un
          nouveau téléphone restauré depuis cette sauvegarde reprend la session sans nouvelle
          connexion, et l'ancien téléphone en est alors déconnecté. Canari ne conserve que la partie
          publique de cette clé, rattachée à la session ; elle disparaît avec la session
          (déconnexion, 30 jours sans utilisation, suppression du compte). Canari n'envoie rien à
          Google : la clé est créée et sauvegardée par le téléphone lui-même.
        </dd>
      </div>
      <div>
        <dt>Transmission</dt>
        <dd>Toutes les communications sont chiffrées (TLS 1.2 au minimum).</dd>
      </div>
    </dl>
  </section>

  <!-- 9 -->
  <section id="age">
    <h2>9. Âge minimum et mineurs</h2>
    <p>
      Canari est réservé aux membres de la communauté de l'École des Mines de Saint-Étienne qui
      disposent d'un compte MiConnect.
      <strong>Il n'est pas destiné aux personnes de moins de 15 ans</strong>
      : cet âge minimum est fixé par référence à l'article 45 de la loi Informatique et Libertés. Un
      élève mineur de 15 ans ou plus peut utiliser Canari et exercer lui-même ses droits (section
      10). Si vous pensez qu'une personne de moins de 15 ans utilise Canari, écrivez à
      <a href="mailto:bureau@rootz-emse.fr">bureau@rootz-emse.fr</a> : son compte sera supprimé.
    </p>
  </section>

  <!-- 10 -->
  <section id="droits">
    <h2>10. Vos droits et comment les exercer</h2>
    <p>Conformément au RGPD, vous disposez des droits suivants :</p>
    <dl class="legal-terms">
      {#each
        [
          [
            'Accès et copie',
            'Obtenir la confirmation que nous traitons vos données et une copie de celles-ci.',
          ],
          [
            'Portabilité',
            'Recevoir les données que vous nous avez fournies dans un format structuré et lisible par machine (JSON).',
          ],
          [
            'Rectification',
            "Corriger une donnée inexacte. Le nom, le prénom et le profil venant de MiConnect se corrigent dans MiConnect ou par une demande de correction dans l'application.",
          ],
          ['Effacement', 'Supprimer votre compte vous-même ou nous le demander (voir ci-dessous).'],
          ['Limitation', 'Demander le gel temporaire du traitement de vos données.'],
          [
            'Opposition',
            "Vous opposer à un traitement fondé sur l'intérêt légitime, par exemple à la conservation de votre ligne dans les cotisations des anciennes bases.",
          ],
          [
            'Directives après le décès',
            "Définir des directives sur la conservation, l'effacement et la communication de vos données après votre décès (article 85 de la loi Informatique et Libertés).",
          ],
        ] as [droit, desc], i (i)
      }
        <div>
          <dt>{droit}</dt>
          <dd>{desc}</dd>
        </div>
      {/each}
    </dl>

    <div class="legal-note">
      <p class="legal-callout-title">Supprimer votre compte</p>
      <p>
        Depuis l'application : <strong>Paramètres > Supprimer mon compte</strong>. La suppression
        est immédiate : profil, publications, adhésions, appareils, jetons de notification, messages
        en attente et messages de salon (avec leurs réactions et épingles) sont effacés. Vos achats
        sont conservés sous une forme détachée de votre compte (auteur « supprimé »), pour ne pas
        trouer la comptabilité des associations. Vos réservations à venir sont annulées, vos
        réponses et vos fichiers de réservation sont supprimés, et votre identifiant est effacé des
        réservations passées, qui gardent le nom affiché jusqu'à leur suppression à un an. Vos
        espaces de réservation personnels sont supprimés avec tout ce qu'ils contiennent, y compris
        les réservations à venir d'autres personnes, qui n'en sont pas prévenues ; l'affiche d'un
        espace d'association est conservée, elle appartient à l'association. Un direct que vous
        diffusez s'arrête et ses données sont supprimées ; vos messages et réactions dans les
        directs, vos coupures, votre retrait éventuel et votre acceptation des règles du direct sont
        effacés, sauf un message signalé, gardé détaché de votre compte jusqu'au traitement du
        signalement (90 jours au plus). Certaines données ne sont pas encore atteintes par cette
        suppression, notamment vos réponses aux formulaires, vos commentaires et réactions sur les
        publications d'autres membres et l'historique des modifications de votre profil : leur
        intégration est en cours, et vous pouvez en demander l'effacement par e-mail dès maintenant.
      </p>
      <p>
        Les fichiers que vous avez envoyés : les images et documents publics que vous avez déposés
        (logos, affiches, images de formulaires) sont effacés avec le compte quand rien ne les
        utilise plus, sauf les documents d'une association, qui lui appartiennent et restent. Les
        fichiers envoyés dans des conversations et les médias de vos publications ne sont pas
        effacés à l'instant même : ils le sont après {durationLabel(retention.days.idleFileDays)}
        sans consultation, et personne ne peut plus les déchiffrer sans vous. Sur l'appareil, la
        copie des fichiers déjà ouverts (voir section 7) est vidée à la suppression du compte.
      </p>
      <p class="legal-fineprint">
        Les données supprimées subsistent dans les sauvegardes pendant la durée indiquée en section
        6. Désinstaller l'application ne supprime pas le compte.
      </p>
    </div>

    <div class="legal-block">
      <p class="legal-block-title">Exercer un autre droit</p>
      <p>
        Écrivez à <a href="mailto:bureau@rootz-emse.fr">bureau@rootz-emse.fr</a> en indiquant le
        droit exercé et votre identifiant de connexion, de préférence depuis votre adresse e-mail de
        l'École. Nous pouvons vous demander de confirmer la demande depuis votre compte avant d'y
        répondre. Nous répondons <strong>dans un délai de 30 jours</strong> ; si la demande est
        complexe, ce délai peut être prolongé de deux mois, et nous vous en informons dans les 30
        jours. La copie de vos données vous est envoyée par e-mail au format JSON. Le contenu de vos
        messages chiffrés n'est lisible que sur vos appareils : sa sauvegarde se fait depuis
        l'application (Paramètres > Sauvegarde).
      </p>
    </div>

    <p>
      Si vous estimez que vos droits ne sont pas respectés, vous pouvez introduire une réclamation
      auprès de la <strong>CNIL</strong> (<a
        href="https://www.cnil.fr"
        target="_blank"
        rel="noopener"
      >
        www.cnil.fr
      </a>).
    </p>
  </section>

  <!-- 11 -->
  <section id="violation">
    <h2>11. Violation de données</h2>
    <p>
      En cas de violation de données susceptible d'engendrer un risque pour vos droits et libertés,
      l'association Rootz la notifie à la CNIL dans les 72 heures après en avoir pris connaissance
      (article 33 du RGPD). Si le risque est élevé, vous en êtes informé directement et dans les
      meilleurs délais (article 34 du RGPD).
    </p>
  </section>

  <!-- 12 -->
  <section id="modifications">
    <h2>12. Modifications de la politique</h2>
    <p>
      Cette politique est mise à jour quand le service ou la loi change. En cas de modification
      substantielle, vous en êtes informé dans l'application au moins 15 jours avant son entrée en
      vigueur. La date de « Dernière mise à jour » en haut de cette page indique la version en
      vigueur.
    </p>
  </section>

  <!-- 13 -->
  <section id="contact">
    <h2>13. Contact</h2>
    <div class="legal-block">
      <p><strong>Association Rootz - EMSE</strong></p>
      <p>
        Maison des Élèves de l'École des Mines, 20 Boulevard Alexandre de Fraissinette, 42100
        Saint-Étienne
      </p>
      <p>
        <a href="mailto:bureau@rootz-emse.fr">bureau@rootz-emse.fr</a>
      </p>
    </div>
  </section>
</LegalDocument>
