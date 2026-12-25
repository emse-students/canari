## P3 - the association request form has no logo upload and the queue no navigation badge

target: 1.12.4

The creation requests are built ([association-creation-requests](../association-creation-requests.md)).
Two pieces were left out: a logo chosen WHILE filing (the API takes a `logoUrl`, but uploads need an
existing entity, so the first admin adds it after the acceptance), and a count badge on the
navigation bar for `/admin/association-requests`, as the pending-events queue has
(`adminQueueCounts`). Delete this entry when both are built, or when the owner says the bell rows are
enough.
