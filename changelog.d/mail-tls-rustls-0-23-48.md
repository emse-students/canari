### Changed - mail-tls moves to rustls 0.23.48; the deprecated ring provider is allowed at one call, with the cost written down

rustls deprecated its ring provider for lacking post-quantum groups; the only alternative cannot build for wasm32, so the mail TLS key exchange stays classical ([mail-client-transport](docs/wiki/mail-client-transport.md#the-crypto-provider)).
