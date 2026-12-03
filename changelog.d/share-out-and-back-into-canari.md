### Fixed - an attachment shared out of Canari and back into a Canari conversation is no longer lost (Android)

"Partager" on an attachment, then Canari in the system sheet, ended in "1 élément partagé n'a pas pu être repris": the capture refused Canari's own FileProvider; it now takes back exactly the one file Canari just shared out, under that share's one-use token, and deletes it at once ([sharing](docs/wiki/frontend/sharing.md#a-message-shared-out-and-back-into-canari-2026-12-03)).
