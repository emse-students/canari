### Fixed - a Canva link showed "Unsupported client - Canva" as its preview

Canva serves a shell page to a bare bot User-Agent. The preview fetcher now sends `Mozilla/5.0 (compatible; CanariLinkPreview/1.0; +https://canari-emse.fr) ... Safari/537.36` (a browser-shaped frame carrying our bot name). Earlier bad cards vanish at the next deploy (in-memory cache). See [chat-delivery](docs/wiki/services/chat-delivery.md#canva-serves-a-bot-user-agent-a-shell-page-2026-11-30).
