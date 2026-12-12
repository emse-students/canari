### Changed - the payer is told in the app when an association refunds them

The notice `lydia_refund_issued` is switched on: its floor (`1.5.3`) is below `minClientVersion` on both estates, and the success path of a refund is measured in production ([legacy-compatibility](docs/wiki/legacy-compatibility.md)).
