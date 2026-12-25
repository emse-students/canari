### Changed - the association, live and calendar-month bodies are measured by the WAF leaf guard

Sixteen handlers typed their JSON body inline (the calendar feed subscription, the shop checkout, the Lydia account link, the live start, chat, reactions and moderation, the calendar-month editor), so the guard could not count their leaves and the pipe bounded no array. They are now classes with each array capped under the 1000-leaf ceiling; every handler keeps its own typed 400 ([request-body-ceiling](docs/wiki/infrastructure/request-body-ceiling.md)).
