### Changed - the channel and internal request bodies of social-service are measured by the WAF guard

The 27 channel routes (send, reorder, access, invite, poll vote, read marks) and 13 internal ones took interface or inline types, which erase at runtime: no whitelist, no size bound. They are now classes with bounded arrays and the guard counts them ([request-body-ceiling](docs/wiki/infrastructure/request-body-ceiling.md)).
