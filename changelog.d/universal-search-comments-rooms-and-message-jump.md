### Added - the universal search finds post comments and booking rooms, and a message hit opens at the message

Two sections join the search: Commentaires (a server search over comments, under the audience of the post each sits under, answering no writer) and Salles (the bookings spaces the reader may book, matched on the device). A message hit in Discussions now opens its conversation at that message, paging older history in when it is not loaded ([design](docs/wiki/frontend/universal-search.md#comments-rooms-and-the-jump-to-a-message)).

The search routes also bound their input: the words are capped at 200 characters and the offset at 1000, so a long string or a deep offset is a 400 instead of a scan; a stale message-jump ask now dies with the navigation, the chat pages and the session.
