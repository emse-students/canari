## P3 - Reading owed - the bio erasure route refuses a body field other than `reason`

target: 1.9.0

On dev `1.8.5-alpha.3` `{"reason":"x","bio":"nouveau"}` answered 204 and erased: the global
`ValidationPipe({ whitelist: true })` stripped the field before the route's own pipe saw it
([reading](a-moderator-erases-a-bio-reading.md), item 4). Fixed: the handler types its body `unknown` (the
global pipe skips a plain Object) and `eraseBioPipe` names `EraseBioDto` itself, so the typed 400
`BIO_ERASURE_TAKES_NO_TEXT` answers. `bio-erasure.spec.ts` now sends the bodies through a real Nest
application with the global pipe installed.

**The reading that deletes this entry**: on dev, the bodies `{"reason":"x","bio":"nouveau"}` and
`{"reason":"x","foo":1}` answer 400 `BIO_ERASURE_TAKES_NO_TEXT` and the bio stays.
