## P2 - burn down the request bodies the WAF guard records as debts

target: 1.10.0

`request-body-leaves.spec.ts` (every NestJS app) fails above 1000 JSON leaves per body DTO and records,
in `request-body-leaves.baseline.json`, what already existed the day it landed: `SetPosterEntriesDto` (1500 leaves, shaped by #4674), `CreateSpaceDto`
(up to 1930 leaves; move the opening hours onto the availability `PUT`), 22 unbounded arrays or
free-form objects in `social-service` (`@ArrayMaxSize` each), and the bodies typed inline or as
`unknown` in the four apps, which the guard cannot measure (give each a DTO). Each fix deletes its
baseline line, and the guard fails if a line is left behind. Mechanism and rule:
[request-body-ceiling](../infrastructure/request-body-ceiling.md).
