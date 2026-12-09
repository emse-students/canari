### Changed - a payment, a booking, a call and a group invite say "needs a connection" BEFORE the tap when offline

One shared guard (`needsConnectionNow`, `Button requiresServer`, `NeedsConnectionNote`) reads the connectivity verdict and disables these controls instead of failing after the tap. See [offline](docs/wiki/offline.md). A control disabled by a wrong "unreachable" verdict can lift it: it asks one probe, and the note offers Retry.
