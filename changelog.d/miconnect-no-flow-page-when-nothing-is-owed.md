### Fixed - MiConnect no longer flashes the terms page at every sign-in, and its title reads right

Every authorization loaded the terms flow's page, whose loading card showed `Conditions d&#x27;utilisation de MiConnect` before redirecting: the bindings are now decided when the authorization is planned (with authentik's plan and policy caches off), so a person who owes nothing is answered with the code directly, and flow titles use a typographic apostrophe ([authentik](docs/wiki/infrastructure/authentik.md#the-terms-of-use-are-a-stage-of-the-authorization-flow-2026-10-16)).
