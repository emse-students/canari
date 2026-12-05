### Added - CI asks the server-rendered frontend it builds for each kind of page

The web build was compiled and started, but never asked for a page. The server `assert-frontend-build.mjs` already starts (node, no `node_modules`) is now asked each kind of page with no backend reachable, and the gate fails on a wrong status or an unsubstituted `/login` head ([cicd](docs/wiki/cicd.md#package-1-opening-a-pull-request-ciyml)).
