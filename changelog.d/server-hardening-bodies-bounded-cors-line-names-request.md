### Changed - post, poll and calendar-event bodies are bounded, and a refused origin names its request

Posts, polls and calendar events now state their largest body, so the edge's 1000-argument limit
can be checked for them ([request-body-ceiling](docs/wiki/infrastructure/request-body-ceiling.md)),
and the services' `CORS DENIED` line carries the method and path of the refused request
([nginx](docs/wiki/infrastructure/nginx.md)).
