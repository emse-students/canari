### Fixed - a flaky timetable settings test waits for the link row

The "removing a link that carries notes" tests clicked the row right after mounting; they now wait for the row to render.
