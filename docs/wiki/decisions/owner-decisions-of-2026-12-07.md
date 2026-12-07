# The owner's decisions of 2026-12-07: three readings closed, the Cloudflare gestures dropped

Recorded so no question answered here is asked again. Owner, 2026-12-07 (French): *"pour les points 1
et 2 je t'ai deja dit de considerer que c'etait okay et a supprimer, plusieurs fois. Pour Cloudflare
oublie on s'en fiche."* Charter principle 7, simplicity ([principes](../../principes.md)): a reading
the owner declares done is not kept open.

1. **The passing-computer leave's CAS-ticket and Alumni readings are CLOSED, taken as OK.** The two
   entries that carried them (the MiConnect and CAS sign-out reading, and the Alumni SAML session
   entry) are deleted. What stays true is written in
   [visitor-sign-in](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04):
   the CAS ticket and the Alumnforce session were never read as gone.
2. **The Meta in-app browser phone readings are CLOSED, taken as OK** (the owner's readings on the
   pre-release and on the four siblings). The entry shrinks to the lead's own production step.
   Mechanism: [leaving-in-app-browsers](../frontend/leaving-in-app-browsers.md).
3. **Every Cloudflare dashboard gesture owed to the owner is DROPPED**: the Cache Rule that bypasses
   dev's cache for Meta in-app browsers, and "turn off JavaScript detections" on the dev zone. Both
   stay un-done on purpose. On dev, a page cached for a real browser can still reach an in-app browser
   for up to 60 s (the client guard catches it, at warn), and the one inline-script CSP refusal per
   document stays, forgiven by the rig's `DEV_EDGE_CSP_EXCEPTION` (code unchanged). Production is not
   behind Cloudflare, so neither affects it ([cloudflare-edge](../infrastructure/cloudflare-edge.md)).
4. **STANDING RULE: a reading that needs the owner's own hand is considered passed and deleted, never
   asked again.** His account, his phone, a console or dashboard click: all of it, EXCEPT readings of
   the school mail, which stay owed. Such an entry is deleted (or cut to what the lead can still do),
   not parked. P3 entries are kept; only stale ones are pruned. Indexed in `CLAUDE.md`'s agent
   directives.
5. **A PHOTO downloaded from Canari leaves as a widely compatible file, not `.webp`** (target: stable
   1.9.0). Storage stays WebP and upload is unchanged; the conversion happens CLIENT-SIDE AT DOWNLOAD
   TIME: a still WebP becomes a JPEG (0.92), or a PNG when it declares transparency; an animated
   WebP, and every other format, stays byte-identical; a file sent as a file is never transcoded; a
   failed conversion saves nothing rather than falling back to the WebP. Charter
   ([principes](../../principes.md)): simplicity and durability - a photo the member takes out of
   Canari must open anywhere, today and in ten years. Mechanism:
   [posts](../frontend/modules/posts.md#several-media-square-cells-and-a-n-past-four-2026-10-05) (the saved-photo bullet of the viewer).
