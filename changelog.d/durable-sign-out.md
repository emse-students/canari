### Fixed - a sign-out the server never answered keeps its credential until it does

On a phone that carries its own credential (iPhone, desktop build), a sign-out whose revocation got no answer now keeps the credential in the protected store file and retries at the next start and when the network returns; an answer from the server erases it (an edge page or a 5xx does not). Android's cookie session stays open ([account-restore](docs/wiki/account-restore.md#threat-model)).
