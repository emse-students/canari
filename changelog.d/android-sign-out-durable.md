### Fixed - an Android sign-out the server never heard of is retried

On Android the session is an HttpOnly cookie, so a sign-out that never reached the server left nothing to retry with. The app now reads the cookie at sign-out, parks it in its protected (backup-excluded) file, expires the jar cookie and retries the revocation until the server answers ([account-restore](docs/wiki/account-restore.md#threat-model)).
