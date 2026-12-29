# The legacy association push-mute rows may outlive an account erasure until the stage-two drop

Owner, 2026-12-29: the old association-notification "mute" rows are no longer written, but an account erased
before the table is dropped (stage two, `1.12.6`) leaves its rows until then. They hold an account id and an
association id and nothing else. The owner's answer: *accept, and write it into the register*.

The window is recorded in the [register of processing](../../compliance/register-of-processing.md) with its end
(the stage-two drop). Charter principle 1 and the GDPR erasure duty are the reason it is written down rather than
left implicit.
