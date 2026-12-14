# Recorder

Clip your favourite moments from videos without leaving IINA.

## Features

- Choose a clip range from the IINA sidebar.
- Export as `.mp4` with FFmpeg beside the source video.
- **Fast copy** (default): trims instantly without re-encoding; the start snaps to a keyframe.
- **Re-encode**: frame-accurate export with:
  - H.264, H.265 or AV1;
  - five quality levels, shown with their CRF value (or VideoToolbox `q` value);
  - an encoder speed (fast, medium, slow) for the software encoders;
  - an optional downscale (never enlarges);
  - Apple VideoToolbox acceleration (H.264/H.265 only);
  - an optional centered 9:16 crop.
- Audio channels: none, mono or stereo at 48 or 44.1 kHz, always encoded as AAC. The audio
  options are hidden when the video has no audio track.
- **Several exports in a row**: after a clip is created the sidebar stays open with your range and
  settings, so you can change them and export again. Exporting the same video again replaces the
  clip created earlier in the session. Clips are written to a hidden temporary file next to the
  final one and moved into place only when FFmpeg succeeds, so a failed export never damages the
  previous clip. Recorder never overwrites any other file. The session ends
  when you close the sidebar, start a new clip from the menu, or load another video.

## Requirements

- IINA 1.4.0 or newer
- FFmpeg installed through Homebrew or configured in Recorder preferences
- Node.js 22 or newer and pnpm 11 for local development

Recorder checks `/opt/homebrew/bin/ffmpeg` on Apple Silicon and `/usr/local/bin/ffmpeg` on Intel
when no custom path is configured.

## Installation

Requires IINA 1.4.0 or later and FFmpeg.

1. Open IINA → Settings → Plugins.
2. Choose **Install from GitHub** and enter:
   `https://github.com/5thDimensionalVader/recorder-iina`
3. Enable **Recorder**.
4. Open a local video, then choose Plugins → **Start Clipping** or press <kbd>⌥⇧R</kbd>.

Recorder detects Homebrew installations of FFmpeg automatically. If FFmpeg is installed somewhere
else, open IINA → Settings → Plugins → Recorder → Preferences and enter the full path to the binary.
Completed clips are saved beside the source video.

## Local development and testing

Requirements: macOS, Node.js 22 or later, pnpm 11, and FFmpeg.

```sh
pnpm install
pnpm check
```

Recorder is organized as a pnpm workspace:

- `@recorder/contracts` contains the typed messages shared by the plugin and webview.
- `@recorder/plugin` contains the TypeScript IINA runtime bundled with esbuild.
- `@recorder/ui` contains the React and TypeScript sidebar bundled with Vite.

To test the checkout directly in IINA, first uninstall the GitHub copy so IINA does not load two
plugins with the `com.recorder.iina-plugin` identifier. Make the IINA plugin CLI available if it is
not already on your `PATH`:

```sh
ln -s /Applications/IINA.app/Contents/MacOS/iina-plugin /usr/local/bin/iina-plugin
```

Then build and link the development checkout:

```sh
pnpm iina:link
```

Restart IINA after linking or rebuilding. Remove the development link with:

```sh
pnpm iina:unlink
```

Other useful commands:

```sh
pnpm dev        # preview the sidebar UI in a browser
pnpm build      # create and validate the production bundle in dist/
pnpm typecheck  # type-check every workspace package
pnpm test       # run plugin unit tests
pnpm lint       # run ESLint
pnpm format     # format source and configuration files
```

The production `dist/` bundle is committed because IINA installs the plugin directly from the
GitHub repository. `Info.json` loads `dist/index.js`, and the sidebar is packaged as a self-contained,
CSP-hashed `dist/ui/window/index.html` for IINA's file-backed WKWebView. These files are generated
artifacts; edit the sources under `packages/` and run `pnpm build` instead of editing `dist/`
directly.
