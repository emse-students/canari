### Added - an iPhone with new-mail notices on is woken every ten minutes to check the school mailbox itself

The server sends each subscribed iPhone a silent push that carries only its type; the woken app runs the one mail check the background refresh runs, on the device, with the password sealed there. The server stores one boolean per device registration (chat-delivery migration 060) and claims each round in the database, so two replicas never send it twice; gated by `mail_mode` ([lot 4c](docs/wiki/mail-client-transport.md#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a)).
