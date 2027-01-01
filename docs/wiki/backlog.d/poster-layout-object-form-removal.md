## P3 - Remove the poster `layout` and carte object forms from the server once every phone is on 1.12.5 or later

target: 1.12.7

Since 2026-12-30 the client always sends the poster layout as `layoutText` and the carte as a JSON string; the server still reads the old object forms for builds below `1.12.5` ([legacy-compatibility](../legacy-compatibility.md#poster-layout-and-carte-the-object-forms-the-server-still-reads-removal-condition)), and the object `layout` is an `exemptProperties` entry of the request-body guard that goes with it. **Condition:** `minClientVersion` at or past `1.12.5` on both estates, read from `GET /api/version` (due around 2027-01-09). Then delete the object forms, the `exemptProperties` entry and its baseline line, and the legacy-compatibility section, in one pull request. Split out of the server-hardening entry by the lead on 2027-01-01.
