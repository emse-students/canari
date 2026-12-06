### Fixed - an iOS release job re-run after its TestFlight upload no longer re-uploads

The iOS job now asks App Store Connect whether the build number is already there before `altool` runs, and skips the upload when it is; an unreachable API fails the job ([cicd](docs/wiki/cicd.md#the-ios-upload-asks-apple-whether-it-already-holds-the-build-2026-12-06)).
