### Fixed - the pre-034 ordering integration test no longer depends on the millisecond it runs in

`serves a pre-034 inline row on a key group unchanged` seeded its legacy row with the database's microsecond `now()` while the shared record carries a JS instant cut to the millisecond, so two writes in one millisecond sorted the shared record first and failed the test once in a full run. The legacy row now carries an older explicit `createdAt`, as a real pre-034 row does. Test-only; no service code changed.
