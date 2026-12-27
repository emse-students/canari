### Fixed - form definition bodies are bounded, and a long space question list can be saved

The form definition arrays (questions, options, rows, payment methods) now carry safety ceilings the WAF guard measures, the map publish body is a declared class, and `PATCH bookings/spaces/:id` is allowed to carry the packed envelope the client already sends above the leaf budget, so a space with many questions is no longer refused as an unknown packed route ([request-body-ceiling](docs/wiki/infrastructure/request-body-ceiling.md)).
