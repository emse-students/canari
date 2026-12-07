### Fixed - the mailbox resumes and the outbox drains when the network is proven back

The mail client followed the browser's `online` event, which fires before DNS works, so its one retry failed and nothing retried until the app was backgrounded. It now follows the app's proven reconnect ([mail client](docs/wiki/mail-client.md#the-network-returns-the-mail-client-follows-the-proven-reconnect-2026-12-07)).
