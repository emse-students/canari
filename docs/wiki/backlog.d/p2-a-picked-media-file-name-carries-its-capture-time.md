## P2 - a picked photo or video keeps its file name, and a gallery name is its capture time (review of the video metadata strip, 2026-12-01; principle 1)

target: 1.8.6

**What is wrong.** A prepared video keeps its source's stem (`outputName` in
`prepareVideoForUpload.ts`) and a compressed photo keeps its name (`compressImage` in `media.ts`).
An Android gallery names a file by its capture time (`VID_20261129_143012.mp4`,
`IMG_20261129_143012.jpg`), and the name travels to every reader inside the encrypted message
(`MediaRef.fileName`). The container is stripped ([video-preparation](../frontend/video-preparation.md#the-video-leaves-without-its-metadata-2026-12-01-charter-principle-1));
the name still says when.

**The fix:** one rule for both kinds, at the seam where a picked file becomes the prepared one - a
neutral name (`photo.jpg`, `video.mp4`) for a picture or a video the device re-encoded, the original
name kept only for a document the member attached as a file, where the name is the content. Its gate:
a test that prepares `VID_20261129_143012.mp4` and `IMG_20261129_143012.jpg` and finds neither digit
run in the prepared `File.name`.
