## P3 - iOS: the share sheet still offers a "Canari Test Alpha" tile after Alpha signs out

target: 1.12.0

Read on `1.11.2-alpha.1` ([readings](../device-readings-1-11-2-alpha-1.md)); it was already in the baseline, so not a regression. Find the source of the tile (the donated intents or the share extension's own cache) and clear it at sign-out.
