### Fixed - the macOS desktop build imports its signing certificate itself, and says why when it cannot

The Developer ID `.p12` is now decoded, stripped of line breaks and imported into a temporary keychain by `desktop-signing.sh`, instead of by Tauri's opaque import that failed every run. A refusal is a named error. See [desktop-app](docs/wiki/desktop-app.md#signing).
