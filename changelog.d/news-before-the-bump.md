### Fixed - a release of a new version is refused until its what's-new is written

The first pre-release of a new version moved `frontend/package.json` before any news named it, turning `main` and every open pull request red. The release now refuses it right after the preflight, and the bump before its first write, naming the guide id or `NO_NEWS_FOR` line and the store notes line to write ([cicd](docs/wiki/cicd.md#the-news-is-checked-before-the-version-moves-2026-12-22)).
