### Changed - an admin or maintainer arms their own pull requests, and the arming workflow names no account

The author's repository role (admin or maintain), read live, replaces the hardcoded login: such a pull
request merges on a green `CI passed` with no label and no approval, anyone else still needs the label
and a maintainer's approval, and a role that cannot be read fails closed
([cicd](docs/wiki/cicd.md#who-arms-a-pull-request-the-maintainer-and-dependabot-by-themselves-everyone-else-by-label-and-a-maintainers-approval-2026-12-16)).

The App key now lives only in an environment restricted to main, release branches and tags (hardening; the owner moves the secrets, steps in the decision page).
