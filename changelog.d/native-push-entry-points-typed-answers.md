### Changed - Android: the push entry points that answered a bare boolean now say why they failed

The key-group join's settle and finish, the pending-DB sweep, the outbox mirror's write, append and fold, and the push-log append answer `ok`, `declined:<cause>` or `failed:<cause>` from a closed contract, and each Kotlin caller logs the cause: a refusal that is a fact (the slot moved under a settle) is no longer an error. See [mobile](docs/wiki/frontend/mobile.md#the-other-push-entry-points-answer-a-typed-cause-too-1125).
