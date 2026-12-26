### Changed - every request body of chat-delivery-service and core-service is a class, and a stray key is a 400

The 69 bodies of chat-delivery-service and the 9 of core-service that were typed inline (so the WAF leaf guard could not count them and the pipe silently dropped unknown keys) are now classes. An unknown key is refused with a 400 that logs the class and the key names, never a value; opaque MLS payloads stay bounded strings. The baseline of untyped bodies is empty and a gate keeps it so ([request-body-ceiling](docs/wiki/infrastructure/request-body-ceiling.md)).
