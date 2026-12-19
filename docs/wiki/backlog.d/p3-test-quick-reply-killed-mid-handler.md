## P3 - the quick reply killed mid-handler: a deterministic seam

target: 1.12.1

Item 5 of #4974 (reply then kill) cannot be read on the bench: `am kill` is refused while the handler runs and force-stop is forbidden ([readings](../device-readings-1-11-2-alpha-1.md)). Find a deterministic seam, such as an instrumented test that kills the process between the send and the record.
