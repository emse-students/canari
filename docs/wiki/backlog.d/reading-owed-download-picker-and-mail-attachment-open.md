## P2 - Reading owed - the save picker survives a one-time grant, a save during a call goes to Downloads, a mail attachment opens in the app

target: 1.11.1
reading-bucket: D
reading-when: next-alpha
reading-fixtures: Mi 9T signed in on dev, a second dev account to call, a mail account holding one PDF, one image, one video and one audio attachment
reading-procedure: (a) with the microphone grant set to "only this time" beforehand and NO call running, save a photo from a chat: the system picker opens, a location is chosen, the app is still alive and the file is there; (b) start a call, then save a photo from the chat while it runs: no picker, a toast "Enregistré dans Téléchargements" with an Open button, the call is still running, the file is in Downloads, and Open shows it; (c) in the mail client tap Open on the PDF, the image, the video and the audio attachment: each shows in the in-app viewer with no file written, and the Save button of each still saves; PASS = all three; `adb logcat` or the in-app log shows `[download] picker: ...` for (a) and `[download] Downloads, no picker: call phase incall ...` for (b)

Built in #4933 (owner, 2026-12-16, [decision](../decisions/2026-12-16/every-download-asks-where-to-save.md)):
the save picker is used everywhere, except on Android while a call or a recording holds the microphone,
where the 2026-12-13 silent write to Downloads is kept and its notice carries an Open action (new native
command `open_download`, `GalleryPlugin.openDownload`, never compiled or run off the bench). A mail
PDF, image, video or audio attachment opens in the app's own viewers.

Known limit to read for: a video-only camera stream is not seen as "microphone in use", so a save
while only the camera runs (no audio) still opens the picker.
