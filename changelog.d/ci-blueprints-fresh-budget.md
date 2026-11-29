### Fixed - the fresh MiConnect blueprints leg no longer runs into its CI budget

Its last ten runs took up to 18.1 min and two were cancelled at the 20-minute budget with no assertion
failed; the budget is now 40, twice the measured maximum ([cicd](docs/wiki/cicd.md)).
