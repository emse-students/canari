# The sealed community state hides names from the SERVER only, never from members

Owner, 2026-12-16, relayed by the lead after reading the slice E1 design. Charter principle 1 (your
messages are yours) and principle 7 (simplicity), [principes](../../../principes.md).

The owner, on seeing a private salon's name vanish for an administrator who has not joined it:
*"Non alors, pour quelqu'un qui est deja dans la communaute, il faut voir les noms des salons. Sinon on
imagine bien que ca poserait probleme des lors qu'il y a >=2 salons "prives"."* and *"je crois qu'on
s'est mal compris, l'objectif etait vraiment de rendre les choses plus opaques cote serveur, pas
utilisateur"*.

What is decided:

1. **What each person sees and can do stays exactly as today.** An administrator who has not joined a
   private salon keeps seeing its name and the "Rejoindre" button, and renames it without joining.
2. **EVERY salon record, private salons included, is sealed with seeds distributed on the COMMUNITY key
   group**, never on a private salon's own group. A `state1:salon:<cid>` seed is accepted only on the
   community group of that salon's community.
3. **Who is SERVED a salon record stays the server's current listing rule** (`channelIsListedFor`: a reader of the salon, OR a manager of the community, so an unjoined administrator keeps its name; corrected after review, the first draft said readability alone),
   not widened. For members, hiding a private salon's name therefore rests on that rule and not on
   cryptography: the same as today, no regression.
4. **A device that is not listed a salon drops its record's seed** without storing it, at debug level,
   with no waiting list; the normal repair asks for it if the salon is listed later.
5. **Nicknames come second**, after the names, with a report that carries the nickname concerned so
   moderation keeps working ([entry](../../backlog.d/sealed-state-nicknames-second-step.md)).
6. The design's two B-items that assumed the salon's own group (B8, a salon PUT needing the ability to
   read the salon; the public/private revision bump of B9) are removed.

Mechanism: [sealed-names](../../protocols/sealed-names.md#slice-e1---the-design-2026-12-16-revised-after-review-e1a-built-2026-12-16-e1b-waits).
