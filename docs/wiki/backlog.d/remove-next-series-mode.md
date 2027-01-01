## P3 - Remove the old "next" mode of recurring events once phones are on 1.12.5 or later

target: 1.12.6

`1.12.5` makes every client agenda read pass `occurrences` explicitly. Once `minClientVersion` is at or above `1.12.5` on both estates (re-read `GET /api/version`), delete the `next` mode, the `seriesModeOf` opt-in and the default from the two routes and `calendar-series-read.ts` with its spec, then the "Recurring-event `next` mode" paragraph of [legacy-compatibility](../legacy-compatibility.md). Why not at `1.12.4`: three `1.12.4` callers relied on the default.
