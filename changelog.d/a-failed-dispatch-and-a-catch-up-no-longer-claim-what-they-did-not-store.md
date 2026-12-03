### Fixed - a frame whose handling failed, and a catch-up cut short, no longer count as read

A reaction or event whose handling threw is now repaired when the server delivers it again, instead of being dropped as a duplicate. A history catch-up marks its frames as read only once their messages are stored and its keys are live. The acks withheld on unstored messages, and the rows the store refuses, are now counted on the server ([chat](docs/wiki/frontend/modules/chat.md#rows-before-ratchet-the-redelivered-dispatch-the-walks-marks-and-the-rate-2026-12-02)).
