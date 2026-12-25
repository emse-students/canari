### Fixed - a Welcome can no longer graft a foreign group onto a real 1:1 conversation

A direct conversation is now decided from the group's own MLS members, never from the name or flag the server supplies: at a Welcome, at discovery, in the boot repair, after a rejoin and before the boot merge folds two of them. Only a tree with two users besides you turns a conversation into a group; a revoked peer device or your own eviction leaves a real 1:1 as it is ([lifecycle](docs/wiki/frontend/modules/chat-group-lifecycle.md)).
