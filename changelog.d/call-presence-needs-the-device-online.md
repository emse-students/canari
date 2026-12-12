### Fixed - a killed app no longer reads as "in a call" for up to two hours

A call-presence claim is now believed only while its device is online (the gateway's own presence key), so a crash or a killed app stops warning the user's other devices once its socket is gone; a service retired by an account switch attempts its clear, which after the switch reaches the new account's key or, after a sign-out, a 401, so the gateway proof is what bounds the old claim. See [chat-delivery](docs/wiki/services/chat-delivery.md).
