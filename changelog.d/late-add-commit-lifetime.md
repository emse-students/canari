### Fixed - a member reading a commit late is no longer frozen at its epoch

A member who processed a commit after the KeyPackage it added had elapsed was refused that commit for ever (`LifetimeError(Expired)`), so the conversation showed empty. The receiving side no longer re-checks that lifetime (vendored openmls, admission untouched) ([late-add-commit-lifetime](docs/wiki/protocols/late-add-commit-lifetime.md)).
