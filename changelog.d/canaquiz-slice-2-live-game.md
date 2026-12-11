### Added - CanaQuiz slice 2: the live game on the server (join code, host controls, timed questions, scoring, ranking with gaps and streaks), behind an OFF switch

A host can run a quiz: a 6-digit code, start/next/end, a server-held question and timer, idempotent answers, half-flat half-decaying points, a ranking where each player sees the gap to the one just ahead and a streak of correct answers (nobody is ever designated last). Nothing draws it yet and every route answers 404 unless `CANAQUIZ_ENABLED` is `true` ([canaquiz](docs/wiki/frontend/modules/canaquiz.md)).
