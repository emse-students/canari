### Fixed - opening a discussion asks the server for its history once

The press, a notification landing and the reconnect catch-up used to each replay the same discussion's stream; they now share the load in flight, while a stream change or a forced reload still loads ([S17 entry](docs/wiki/backlog.d/p3-ios-opening-a-salon-loads-the-history-page-four-times-within-50-ms.md)).
