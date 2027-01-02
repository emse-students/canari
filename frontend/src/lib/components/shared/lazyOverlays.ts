/**
 * THE OVERLAYS LOADED ON OPEN (WP-W5), one loader each so every caller shares one chunk and the
 * bundle budget (`scripts/check-bundle-budget.mjs`) keeps them off the first screen. A static
 * import of one of these components anywhere on `/chat` or `/posts` puts it back.
 */

/** The full-screen CanaReel viewer. */
export const loadReelViewer = () => import('$lib/components/reels/ReelViewer.svelte');

/** The in-app camera. */
export const loadCameraOverlay = () => import('$lib/components/reels/CameraOverlay.svelte');

/** The in-app PDF reader. */
export const loadPdfViewer = () => import('$lib/components/shared/PdfViewerModal.svelte');
