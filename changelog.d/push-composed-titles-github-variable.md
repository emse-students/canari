### Changed - the composed-titles switch is set from GitHub

`PUSH_DEVICE_COMPOSED_TITLES` is now a GitHub variable of the `development` and `production` environments (new `var:` source in the deploy manifest) instead of a value written on the host, so it can be flipped without host access; unset stays off ([slice E2c](docs/wiki/protocols/sealed-names-slice-e2-cd.md)).
