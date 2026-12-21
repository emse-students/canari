### Changed - a reporting-scheme act refused as void tells the referent which rule broke

The core now crosses the wasm and Tauri boundary as `would-be-void:<rule>` instead of the bare code, so a referent no longer in post, an act that is another referent's, or a proposal already settled each get their own message ([entry](docs/wiki/backlog.d/vss-reporting-scheme.md), [life cycle](docs/wiki/protocols/vss-life-cycle.md)). Older cores that send the bare code keep working.
