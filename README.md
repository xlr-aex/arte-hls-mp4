# ARTE – HLS MP4 Downloader

Tampermonkey/Greasemonkey userscript that detects the HLS streams of ARTE videos and
remuxes them into a standard MP4 (video + audio), without re-encoding or quality loss.

## Features

- Automatic detection of the HLS stream (`arte.tv`, Akamai CDN) from the page's network requests.
- ISO BMFF remuxing (CMAF/fMP4): fragments are assembled and the MP4 tables
  (`stbl`, `ctts`, `stss`, `edts`…) are rebuilt on the fly. The AAC/HEVC bitstream
  is left untouched.
- Choice of maximum quality: 1080p, 720p or 432p.
- French audio track preferred; audio description is deprioritized in the track ranking.
- Direct write to disk via `showSaveFilePicker` when the browser supports it
  (otherwise the video is buffered in RAM, with a 900 MB limit).
- Manifest link copy, real-time progress (%, MB, MB/s, ETA), cancellation.
- Floating panel anchored near the player, inside an isolated Shadow DOM.

## Known limitations

- Encrypted streams (DRM): not supported; the script deliberately performs no decryption.
- Live streams / playlists without `#EXT-X-ENDLIST`: not supported (VOD only).
- HLS CMAF/fMP4 only, no MPEG-TS.
- Playlists with discontinuities: rejected.
- A French audio track is required for the remux.

## Installation

1. Install [Tampermonkey](https://www.tampermonkey.net/),
   [Violentmonkey](https://violentmonkey.github.io/) or Greasemonkey.
2. Create a new script and paste the contents of
   [`arte_dl.user.js`](./arte_dl.user.js),
   or drag-and-drop the file into the manager's "Utilities" tab.
3. Open an ARTE video page (`https://www.arte.tv/...`) and start playback.
4. The download panel appears near the player as soon as the HLS stream is detected.

## Usage

1. Play the video on ARTE so the HLS stream is loaded.
2. Pick a quality (1080p / 720p / 432p).
3. Click **⬇ Download**: the browser asks where to save the MP4
   (named after the video title).
4. **Stop** cancels the download in progress; **Link** copies the HLS manifest URL.

## Development

When loaded via `require()`/CommonJS, the script exports its parsing/remuxing functions
(`boxes`, `readTrack`, `parseSegment`, `makeMovie`, `mdatHeader`, `raw`, `master`,
`media`), which allows testing them outside the browser:

```js
const { boxes, master, media } = require('./arte_dl.user.js');
```

## Disclaimer

This script does not circumvent any protection measure: encrypted streams (DRM) are
explicitly rejected. It is intended for personal use of ARTE content that is freely
broadcast. Please respect ARTE's terms of use and the copyright law applicable in
your country.

## License

[MIT](./LICENSE)
