### Fixed - an Android save whose picker outlives the app finishes, or says it did not, instead of leaving an empty file

The save is now parked in app-private cache before the picker opens, finished by the recreated
activity, and told to the member after a restart; a camera-only capture and Android 9 during a call
are handled, saves go one at a time and never damage a document the member already had, and `open_download` refuses anything that is not our Downloads row
([decision](docs/wiki/decisions/2026-12-16/every-download-asks-where-to-save.md)).
