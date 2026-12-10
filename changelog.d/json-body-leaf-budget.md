### Fixed - big lists no longer hit the edge's 1000-value wall on the way to the server

A request body with more than 1000 values is refused by the edge before any service sees it: a large message-acknowledgement backlog, a pasted stock of partnership codes, a drawn map or a long list of poster entries could stop working at that size. They are now cut into several requests (or carried as text), and one guard refuses and logs any other over-sized body instead of failing silently. See [json-body-leaf-budget](docs/wiki/frontend/json-body-leaf-budget.md).
