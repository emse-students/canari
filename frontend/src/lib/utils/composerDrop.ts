import { showToast } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';
import { Log } from '$lib/utils/Log';
import { connectAllows, enforcedConnectSources } from '$lib/security/connectAllowlist';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import {
  carriesUninsertableMarkup,
  fetchWebImageFile,
  filesFromTransfer,
  localFileAddressesFromTransfer,
  webImageUrlsFromTransfer,
  WebImageFetchError,
} from '$lib/utils/composerTransfer';

/** What a composer does with the parts of a drop. */
export interface ComposerDropHandlers {
  /** Receives every file the drop produced: real files, or web images fetched from their address. */
  onFiles?: (files: File[]) => void;
  /** Receives the dropped `text/plain`, for a composer with a text body; absent = text is ignored. */
  onText?: (text: string) => void;
  /**
   * Set while this composer's attachments are locked: a drop offering a file or a web image is
   * handed here, before any fetch, and goes no further. Text still drops.
   */
  refuseFiles?: () => void;
}

/**
 * THE ONE DROP RULE of every composer (chat panel, chat editor, post sheet): a drop is read in a
 * fixed order and each shape ends in an attachment, a text, or a sentence - never in silence.
 *
 * 1. real files (`files` / `items`) -> `onFiles`;
 * 2. a local file's ADDRESS the file manager withheld (Firefox + Nemo) -> refusal toast, nothing inserted;
 * 3. an image dragged from a web page (an address, no bytes) -> fetched and handed to `onFiles` when
 *    the `connect-src` this runtime enforces allows its origin (Canari's own hosts) and the host
 *    answers it; an origin the policy refuses is refused HERE, before any request, with the same
 *    toast and no console line (`connectAllowlist.ts`); a fetch that fails is logged with its host
 *    and cause;
 * 4. plain text -> `onText`.
 *
 * A locked composer (`refuseFiles`) refuses the shapes of 1 to 3 before any of them is acted on.
 *
 * The transfer is read synchronously, before any `await`: a `DataTransfer` is emptied once the
 * event handler returns.
 */
export function handleComposerDrop(
  dt: DataTransfer | null | undefined,
  { onFiles, onText, refuseFiles }: ComposerDropHandlers
): void {
  const files = filesFromTransfer(dt);
  // Known before anything is tried: a locked composer must not fetch an image only to refuse it.
  if (
    refuseFiles &&
    (files.length > 0 ||
      localFileAddressesFromTransfer(dt).length > 0 ||
      webImageUrlsFromTransfer(dt).length > 0)
  ) {
    Log.d('COMPOSER', 'drop offered a file or a web image while attachments are locked');
    refuseFiles();
    return;
  }
  if (files.length > 0) {
    if (!onFiles) {
      Log.d('COMPOSER', `drop carried ${files.length} file(s); this composer takes none`);
      return;
    }
    onFiles(files);
    return;
  }

  const refused = localFileAddressesFromTransfer(dt);
  if (refused.length > 0) {
    console.warn(
      `[COMPOSER] drop announced ${refused.length} local file(s) but handed over none - the file manager did not give the browser the file`
    );
    showToast(m.composer_drop_file_unreadable());
    return;
  }

  const urls = onFiles ? webImageUrlsFromTransfer(dt) : [];
  if (urls.length > 0) {
    const sources = enforcedConnectSources(isTauriRuntime());
    const fetchable = urls.filter((url) => connectAllows(url, sources, location.origin));
    if (fetchable.length < urls.length) {
      const refused = urls.filter((url) => !fetchable.includes(url));
      Log.d(
        'COMPOSER',
        `drop carried ${refused.length} web image address(es) outside connect-src (${hostsOf(refused)}) - refused before any request`
      );
    }
    if (fetchable.length === 0) {
      showToast(m.composer_drop_web_image_refused());
      return;
    }
    void attachWebImages(fetchable, urls.length - fetchable.length, onFiles!);
    return;
  }

  const text = dt?.getData('text/plain') ?? '';
  if (text && onText) {
    onText(text);
    return;
  }
  if (carriesUninsertableMarkup(dt)) {
    Log.d('COMPOSER', 'drop carried markup with no file and no text - nothing inserted');
  }
}

/**
 * Fetches each address; whatever arrives is attached, whatever does not is said out loud - once,
 * together with the `refused` addresses the policy kept from being fetched at all.
 */
async function attachWebImages(
  urls: string[],
  refused: number,
  onFiles: (files: File[]) => void
): Promise<void> {
  Log.d('COMPOSER', `drop carried ${urls.length} web image address(es), no file - fetching`);
  const results = await Promise.allSettled(urls.map((url) => fetchWebImageFile(url)));
  const files: File[] = [];
  let failed = 0;
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') {
      files.push(result.value);
      return;
    }
    failed++;
    const reason = result.reason instanceof WebImageFetchError ? result.reason.reason : 'unknown';
    // The host tells the causes apart; the query string may carry a token, so it is not logged.
    let host = 'unparsable address';
    try {
      host = new URL(urls[i]).host;
    } catch {
      // keep the placeholder
    }
    console.warn(`[COMPOSER] dropped web image from ${host} not attached (${reason})`);
  });
  if (files.length > 0) onFiles(files);
  if (failed + refused > 0) showToast(m.composer_drop_web_image_refused());
}

/** The hosts of some addresses, for a log line: the query string may carry a token, so never the URL. */
function hostsOf(urls: string[]): string {
  return urls
    .map((url) => {
      try {
        return new URL(url).host;
      } catch {
        return 'unparsable address';
      }
    })
    .join(', ');
}
