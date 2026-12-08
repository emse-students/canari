### Fixed - the agenda and your own profile open from the device when the server cannot be reached

Both used to open on nothing offline. They now draw the last answer they were shown, sealed under the device key and gone at sign-out, with a "saved copy" notice; a refusal from the server is never covered. One shared primitive, `lastAnswerCache`, for the forms and the associations next ([offline](docs/wiki/offline.md#the-last-answer-cache-192)).
