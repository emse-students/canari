### Fixed - launching a CanaQuiz game works again, CanaQuiz is reachable from the Menu, the quiz card fits a phone

The client parsed the create-game answer as a game state; it is now read as the three facts the server sends, and both sides share one wire contract ([canaquiz](docs/wiki/frontend/modules/canaquiz.md#the-game-screens-slice-3-ui)). The Menu lists CanaQuiz where the server switch is on, and the quiz card stacks its buttons under the title on a phone.
