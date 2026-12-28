### Changed - every push is a wake: the full push path, the sentence shim and `platform_config.push_mode` are removed

A device that never declared a wake (a build under the `1.12.0` floor) is sent nothing, counted as `wake-undeclared` in `push_delivery_daily`; social-service sends no server-composed sentence; migration 055 (held) drops the inert `push_mode` column ([content-free-push](docs/wiki/protocols/content-free-push-2026-12.md#15-no-full-push-exists-any-more-owner-2026-12-27)).
