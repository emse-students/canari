### Fixed - an iPhone with no carried credential no longer sends a refresh the server can only refuse

Every refresh now stops at the source when no cookie can exist (iOS) and the credential store is empty, so a resume or push-wake `getToken` ends as the 401 would have, with nothing sent ([sessions](docs/wiki/sessions.md#the-credential-a-client-carries-itself)).
