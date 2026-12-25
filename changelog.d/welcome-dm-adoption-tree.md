### Fixed - a Welcome can no longer graft a foreign group onto a real 1:1 conversation

A direct conversation is now decided (at a Welcome, at discovery, in the boot repair, after a READD join, and before the boot merge folds two of them) from the joined group's own MLS members (this account plus exactly one peer), never from the name the server supplies: a forged `me::alice` name onto a tree without Alice stays a group and Alice's existing conversation is not re-keyed ([lifecycle](docs/wiki/frontend/modules/chat-group-lifecycle.md)).
