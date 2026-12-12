### Changed - Lydia's payer page opens inside the app on a phone

"Payer" on a form, the public form and the shop now shows Lydia's page in a Chrome Custom Tab (Android) or a `SFSafariViewController` (iOS) kept over Canari, instead of handing the payer to the system browser. The payment state is still read from Lydia on each return, and on iOS the sheet's close and the payment's own return are explicit edges rather than a clock. See [forms](docs/wiki/frontend/modules/forms.md#lydias-payer-page-opens-inside-the-app-2026-12-12).
