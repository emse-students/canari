/**
 * THE FIRST SCRIPT OF A DEMO PAGE (`demoBuild()` injects it ahead of the app). It installs the fake
 * network and the fictional session BEFORE the app evaluates, so the app finds a signed-in student
 * and talks to `fakeApi` instead of a server.
 *
 * Only a demo build ever bundles this file: nothing under `src/` imports it, and the production
 * bundle check (`scripts/check-no-demo.mjs`) fails the build if its marker is found there.
 */
import { installFakeNetwork } from './fakeNetwork';
import { seedDemoSession } from './session';

installFakeNetwork();
seedDemoSession();
