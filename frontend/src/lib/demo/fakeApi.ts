/**
 * THE FAKE API, in one place: every route the demo answers is registered by a file of `routes/`, and
 * `fakeNetwork.ts` asks {@link matchRoute} for the one that fits a request. An unlisted request is
 * not answered here: the network layer says so on the console.
 */
export { matchRoute, type DemoRequest } from './registry';

// The routes register themselves on import, one file per area of the app.
import './routes/session';
import './routes/feed';
import './routes/people';
import './routes/spaces';
import './routes/associations';
import './routes/forms';
import './routes/games';
