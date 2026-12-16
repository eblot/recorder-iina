# Recorder (fork)

This is a fork of [Recorder for IINA](https://github.com/5thDimensionalVader/recorder-iina) by
5thDimensionalVader, a plugin that clips moments from videos without leaving
[IINA](https://iina.io). See the original project for the plugin's description, documentation and
upstream releases.

> **Note:** every change in this fork was written by an AI assistant (Claude, by Anthropic), not by
> the repository owner. The owner directed the work and tested the result in IINA, but has not
> written the code themselves. Review it before relying on it.

## What this fork changes

### The sidebar

Choose **Plugins → Create Clip** (<kbd>⌥⇧R</kbd>) to open the Recorder sidebar in IINA. From top to
bottom it shows:

- the clip range, with the start and end positions, the buttons that capture the current playback
  position, and fields you can type a time into;
- the export mode (Fast copy or Re-encode);
- the re-encode options: video codec, quality, encoder speed, resize, hardware acceleration and
  vertical crop;
- the audio options (channels and sample rate), hidden when the video has no audio;
- the **Create clip** and **Close** buttons.

<p align="center">
  <img src="recorder.png" alt="The Recorder sidebar in IINA, showing the clip range and export options" width="356">
  <br>
  <em>The Recorder sidebar in IINA, in Re-encode mode with an end point not yet set.</em>
</p>

### Smaller permissions

- The `network-request` permission and the `allowedDomains` list are removed. The plugin never
  made any network request.
- Only `show-osd`, `show-alert`, `video-overlay` and `file-system` remain. IINA cannot restrict
  `file-system` to specific folders, so the plugin limits itself in code (see below).

### Safer FFmpeg and file handling

- FFmpeg runs without a shell and never reads from stdin.
- It refuses to overwrite an existing file and only reads local files (no network protocols).
- Source and output paths are validated before anything starts. Relative paths, `..` segments,
  control characters and overly long paths are rejected.
- Clip names are derived only from the source path, never from player metadata.
- Each clip is written to a hidden temporary file next to the final one, then moved into place
  with `/bin/mv`. The `mv` arguments are strictly checked: both paths must be in the same folder,
  and the names must match the expected temporary and clip patterns. `--` ends the options.
- If FFmpeg fails, the temporary file is deleted and any earlier clip stays untouched.

### Export options

- Output is `.mp4` (the original produced `.mov`).
- **Fast copy** (default) trims without re-encoding. The cut snaps to a keyframe.
- **Re-encode** gives frame-accurate cuts with:
  - H.264, H.265 or AV1;
  - five quality levels, labelled with their CRF value (or VideoToolbox `q` value);
  - an encoder speed (fast, medium, slow) for the software encoders;
  - an optional downscale that never enlarges the video;
  - Apple VideoToolbox acceleration for H.264 and H.265 (AV1 is always software);
  - an optional centered 9:16 crop.
- Audio is always AAC: none, mono or stereo, at 48 or 44.1 kHz. The audio options are hidden
  when the video has no audio track.
- Seeking happens before decoding, so fast copy is near-instant and re-encoding no longer decodes
  the video from the beginning.

### Several exports in a row

- The sidebar stays open after an export, so you can change settings and export again.
- Exporting the same video again replaces the clip created earlier in the session. The plugin
  never overwrites any other file.
- The session ends when you close the sidebar, start a new clip from the menu, or load another
  video.

### Adjustable start and end

- The start and end can be changed at any time without closing the sidebar, either with the
  buttons that capture the current playback position or by typing a time (`90`, `1:30` or
  `0:01:30`).
- Setting a point no longer pauses playback.

### Other

- The menu item is called **Create Clip** (shortcut <kbd>⌥⇧R</kbd>).
- Completed clips are saved beside the source video.

## Installation

Requires IINA 1.4.0 or later and FFmpeg (Homebrew paths are detected automatically; otherwise set
the path in the plugin's preferences).

1. Open IINA → Settings → Plugins.
2. Install from GitHub with `https://github.com/eblot/recorder-iina`, or link a local checkout
   (see below).
3. Enable **Recorder**, open a local video, then choose Plugins → **Create Clip**.

Uninstall the original Recorder first: both use the `com.recorder.iina-plugin` identifier.

## Development

Requires macOS, Node.js 22 or later, pnpm 11 and FFmpeg.

```sh
pnpm install
pnpm check      # typecheck, lint, tests, format check and build
pnpm iina:link  # build and link the checkout into IINA (restart IINA afterwards)
pnpm iina:unlink
```

The `dist/` bundle is committed because IINA loads it directly. Edit the sources under `packages/`
and run `pnpm build` rather than editing `dist/`.

## License

ISC, as declared in `package.json`. The original repository does not ship a license file; see it for details.
