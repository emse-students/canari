### Fixed - the focus action test no longer reads the return value of a void function

CodeQL alert 2688 (`js/use-of-returnless-function`) failed the scheduled alert gate; the test now asserts the behaviour instead of the `undefined` return ([cicd](docs/wiki/cicd.md)).
