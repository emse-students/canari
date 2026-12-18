## A path-filtered green on main hides a red parent (2026-12-18)

target: 1.11.2

**P1.** On 2026-12-18 main went red on `6341384` (#5011 and a parallel merge each added
`import { SvelteURLSearchParams }` to `routes/calendar/+page.svelte`, and the guest form read a
"tu" string #5025 had added), then the next commit `34b7ac3` (store text only) reported
`CI passed` **green**: its frontend jobs were path-filtered to `skipped`. The release preflight
reads `CI passed` on the commit it ships, so an alpha cut on `34b7ac3` would have passed gate 3
with a frontend that does not compile.

What lifts it: on `main` (push), the path filter must run every job whose inputs changed since
the last commit on which that job **succeeded**, not since the parent - or `CI passed` on a push
must also require the previous main run's verdict to be green. A test in
`.github/scripts/tests/` replays the sequence (red parent, docs-only child) and asserts the child
is not green.

The broken commit was repaired by #5031.
