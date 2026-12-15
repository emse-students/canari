### Fixed - five social-service request arrays now have a size cap

Reordering members, adding partnership codes, voting on a poll and tagging a product refuse an oversized array with a 400 instead of passing it on; the WAF guard's debt list shrank by five ([request-body-ceiling](docs/wiki/infrastructure/request-body-ceiling.md)).
