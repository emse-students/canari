### Security - a passing-computer sign-out ends the MiConnect session again, alone in the browser

On a browser holding only the passing account, the whole-browser wipe erased MiConnect's id_token
before the sign-out could use it, so MiConnect stayed signed in and the next « Se connecter » opened the
account that had left. The reset now takes the token first, and every passing ending - chosen, found
ended by a refresh, or met at the gate - leaves through MiConnect's end-session
([visitor-sign-in](docs/wiki/visitor-sign-in.md#the-miconnect-session-ends-with-every-passing-ending-p1-2026-12-04)).
