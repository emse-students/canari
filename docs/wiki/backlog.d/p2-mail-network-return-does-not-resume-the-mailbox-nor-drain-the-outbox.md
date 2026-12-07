## P2 - the network returning does not resume the mailbox nor drain the outbox until the app is backgrounded

target: 1.9.0

Seen on the Mi 9T, `1.9.0-alpha.7`, 2026-12-07 (reading step 3): the mailbox retried ONCE on the browser `online` event, before DNS worked (so `unreachable`), then never again. The app's own later `[PROMOTE] Network is back` and `Offline session fully promoted` did not trigger the mail resume or the outbox drain: the UI stayed "Hors ligne · 1 mail en attente" for over a minute until a background-to-foreground cycle, after which exactly one send left.

Direction: `MailClient.followReconnect` follows the `online` event and the screen edge; make it follow the app's CONFIRMED reachability signal (`connectivity.onReconnect`, which the layout already uses for the mail mode) so the resume and the drain run when reachability is proven, with no timer. Test: a reconnect after an `unreachable` first attempt resumes the mailbox and drains the outbox.
