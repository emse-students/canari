### Fixed - CanaQuiz: a player who lost the network during a question reads the game again when it returns

A state read that got no answer is now re-read once when the app proves the server reachable again, instead of leaving the screen on the previous ranking until the next frame. See [canaquiz](docs/wiki/frontend/modules/canaquiz.md#a-failed-state-read-is-read-again-when-the-server-answers-again).
