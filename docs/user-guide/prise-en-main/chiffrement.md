# Le chiffrement de bout en bout, en mots simples

Version courte pour un nouveau venu. La version pour les utilisateurs est
[Comprendre le chiffrement de vos messages](../chiffrement-et-historique.md).

## L'image

Un message est une lettre. Avant de partir, votre appareil la met dans un coffre fermé à clé. La clé
n'existe que sur les appareils des personnes de la conversation. Le serveur est le facteur : il voit
l'enveloppe (qui, quand, quelle taille), jamais la lettre.

## Comment ça marche

- **Les clés vivent sur les appareils.** Chaque appareil fabrique ses clés et ne les envoie jamais
  en clair. Le code de chiffrement est écrit une seule fois (Rust compilé en WebAssembly) et utilisé
  partout.
- **Discussions et groupes** : le protocole standard **MLS** (RFC 9420). Chaque conversation partage
  une clé de groupe, renouvelée quand quelqu'un entre ou sort.
- **Salons des communautés** : un mécanisme plus simple, la **graine** : chaque personne qui écrit
  remet à ses lecteurs une clé de départ.
- **Fichiers** : le client choisit une clé, chiffre le fichier avant l'envoi et ne confie à
  `media-service` qu'un bloc opaque.
- **Le PIN** protège les clés au repos sur l'appareil. Perdre le PIN et tous ses appareils, c'est
  perdre l'historique : personne ne peut le récupérer, et c'est voulu.
- **Un nouvel appareil** est admis par le groupe, puis reçoit un message de bienvenue (*Welcome*)
  qui lui donne accès aux conversations futures.

## Règles à ne jamais enfreindre

1. Ne jamais envoyer ni stocker une clé ou un texte clair côté serveur.
2. Ne jamais modifier à la main l'état des clés d'un appareil.
3. Les jetons d'accès restent en mémoire, jamais dans le stockage du navigateur.

Référence : [protocole MLS](../../wiki/protocols/mls-protocol.md),
[chiffrement des salons](../../wiki/protocols/channel-encryption.md),
[WebAssembly](../../wiki/frontend/mls-wasm.md).
