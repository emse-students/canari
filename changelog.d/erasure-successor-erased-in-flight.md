### Fixed - an Alumni duplicate's owed top-ups are no longer left under an account erased while the call was in flight

The erasure call that names a successor reads the successor's erasure job before and after the call, and calls again, closing, when it appeared meanwhile; social then closes every row under it as an erased account's ([account-erasure](docs/wiki/account-erasure.md)).
