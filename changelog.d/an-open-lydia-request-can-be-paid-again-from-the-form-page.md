### Fixed - a payer who leaves Lydia's page without paying can pay again at once

The form page showed "En attente" with no button until the request expired (up to 28 minutes). It now offers "Payer à nouveau": the server cancels the open request at Lydia (or records it if it was paid) and issues a new one ([forms](docs/wiki/frontend/modules/forms.md#an-open-request-is-retried-not-waited-out-2026-12-12)).
