# Sending while the app is away is its own future package, Android first (2026-12-29)

**Decision (lead, reversible, a recommendation only - nothing is built):** the native step of the background publish
queue is one package of its own, built Android first.

- **Android:** an expedited WorkManager job (a foreground service only if the job's limits cut a real upload),
  fed the queue's prepared, encrypted parts and the session record already in the row, so a send continues
  with the webview gone.
- **iOS after**, as a background `URLSession` upload task over the same prepared parts.
- **Why a package of its own:** it is native code verified only by compiling plus a bench-phone reading, it
  needs a hand-off contract between the JS queue and the native worker (who owns the row, how a part is
  acknowledged), and none of that is in the wiki yet. Today a send resumes on return
  ([posts](../../frontend/modules/posts.md#the-background-publish-queue)).

**To start:** a brief naming the contract above, the Mi 9T as the reading device.
