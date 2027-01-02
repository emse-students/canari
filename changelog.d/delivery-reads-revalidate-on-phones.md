### Fixed - the phone and desktop apps no longer re-download unchanged group lists

The MLS client's reads now go through the WebView, whose HTTP cache gets a 304 where the HTTP plugin
downloaded the same answer again ([chat-delivery](docs/wiki/services/chat-delivery-api.md#per-group-reads-revalidate-and-what-that-saves-measured-2027-01-02)).
