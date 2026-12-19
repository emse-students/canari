## P3 - A post's `forms` list names forms its reader cannot read (`not readable by this reader`)

target: 1.12.1

55 `[POSTS] attached form <id> is not readable by this reader - not drawn` in one iOS 1.10.1 log. The client is right to draw nothing and says it once per form per session; the cause is upstream: `posts.forms` is a snapshot `[{id, title}]` served as stored, while `GET /api/forms/summaries` leaves out a form the reader may not read (a draft, an archived association's, a deleted one). So every feed page asks the server about forms the server could have left out of the page itself.

**Build:** in the feed and card reads of `apps/social-service/src/posts/posts.service.ts`, after the page is shaped (`shapeListRow` is synchronous per row), drop from `forms` and `attachedFormId` the ids `FormsService.mayRead` refuses, batched per page and per distinct id; then the client's line becomes unreachable for a current server and stays only for an old one. **Check:** a spec with a draft form on a post read by a non-manager, and one read by the manager.
