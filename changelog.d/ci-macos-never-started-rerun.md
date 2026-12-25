### Fixed - the iOS jobs GitHub never started are rerun automatically (up to three attempts)

When GitHub cancels a queued macOS job with no runner and no step (the alpha.4 and alpha.5 iOS builds), a sweep in `scheduled.yml` reruns just that job ([cicd](docs/wiki/cicd.md#the-macos-jobs-github-never-started-are-rerun-2026-12-25)).
