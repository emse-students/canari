## P2 - an iOS release job that fails after its TestFlight upload cannot be re-run: the re-run re-uploads and Apple refuses the build number

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Found on `v1.8.2-alpha.2` (run 45646856146, 2026-11-25). The App Store job's `altool` upload SUCCEEDED
(build 100800202 on TestFlight), then the last step, `gh release upload Canari.ipa --clobber`
([ios.yml](../../../.github/workflows/ios.yml), "Upload to Release"), failed with HTTP 422
`ReleaseAsset.name already exists` during a GitHub 5xx episode, and no `Canari.ipa` was on the release
afterwards. `gh run rerun --failed` rebuilt the whole job and uploaded again: `altool` answered `-19232`
(the bundle version is already used), and the job went red a second time. TestFlight had the build;
the release page never got its `.ipa`.

**The defect is the job's shape, not the 5xx.** A late, cosmetic step shares a job with the one side
effect Apple refuses to repeat, so the documented recovery (re-running a release whose chain died, as
the comment above that step says) is impossible exactly when it is needed.

**What closes it:** the upload becomes idempotent, keyed on the build number - before uploading, the
job asks App Store Connect whether this build number is already on TestFlight and, when it is, skips
the upload and carries on (same commit and version by construction); and/or the release asset moves to
its own job that a re-run can repeat alone. **The test that proves it:** a script test that runs the
decision against a recorded App Store Connect answer naming the build and asserts "skip the upload,
continue", and one with no such build asserting "upload" - so a re-run after a late failure never
reaches `altool` twice.
