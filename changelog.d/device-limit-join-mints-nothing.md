### Fixed - a device refused for the account's device limit no longer mints a key package at every join

A device the server had refused for the account's limit started a new key package round at every conversation re-join, minting, saving and forgetting fifty keys each time. It now waits until a round succeeds or a device is deleted from this one ([key-package-pool](docs/wiki/protocols/key-package-pool.md)).
