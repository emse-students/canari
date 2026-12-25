### Fixed - the referents' space showed one text for two meanings of `vss_ref_locked`

The key was defined twice in `en.json` and `fr.json` and the last definition silently won, so the locked door showed the "space closed, reopen it" text. The failure text is now its own key and a test refuses any repeated message key ([the check](.github/scripts/tests/messages-no-duplicate-keys.test.mjs)). The plan also drops the shipped `1.12.3` tier ([roadmap](docs/wiki/roadmap.md)).
