## P3 - Split the shared ~1 MB app chunk, then drop the raised chunk-size limit

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

The web build's shared app chunk measures 1,058.59 kB (324 kB gzip, 2026-12-08), which is why
`build.chunkSizeWarningLimit` is 1060 in `frontend/vite.config.js` instead of Vite's 500
([build warnings](../build-warnings.md#chunk-size)). The raise is a measurement, not a fix.

Done when: the stores, the MLS client and the services that only some routes use are reached
through route-level dynamic imports (the guard in `dynamicImportsSplit.test.ts` and the build
warning show which ones really split), the shared chunk is under 500 kB, and the limit is removed
from `vite.config.js` with the wiki section updated. Delete this entry in that PR.
