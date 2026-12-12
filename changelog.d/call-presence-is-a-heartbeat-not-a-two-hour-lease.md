### Fixed - a killed app no longer reads as "in a call" for up to two hours

The device in a call now renews its presence every 30 s and the server believes one write for 90 s, so a crash or a killed app stops beating and its sibling stops being warned within the lease. The proof of life is written by the device it measures, see [chat-delivery](docs/wiki/services/chat-delivery.md).
