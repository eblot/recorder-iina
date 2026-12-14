import type {
  ClipStatusPayload,
  PluginToWebviewMessages,
  ProcessVideoClipPayload,
} from '@recorder/contracts';
import {
  createAvailableClipOutputPath,
  createFfmpegArguments,
  createMoveArguments,
  createTempOutputPath,
  isTempOutputPath,
  timestampToSeconds,
  isLocalSourcePath,
  isProcessVideoClipPayload,
  resolveFfmpegPath,
} from './ffmpeg';

type Sidebar = IINA.API.SidebarView;
type OverlayTone = 'neutral' | 'success' | 'error';

let overlayHideTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * The last clip this plugin wrote in the current session. Only this exact file may be
 * overwritten by a later export of the same video; any other existing file is never touched.
 */
interface ClipSession {
  sourcePath: string;
  outputPath: string;
}
let clipSession: ClipSession | undefined;

function postToSidebar<Name extends keyof PluginToWebviewMessages>(
  sidebar: Sidebar,
  name: Name,
  payload: PluginToWebviewMessages[Name],
): void {
  sidebar.postMessage(name, payload);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function displayOverlay(
  api: IINA.IINAGlobal,
  message: string,
  tone: OverlayTone = 'neutral',
  duration = 3_000,
): void {
  const color = tone === 'error' ? '#ff6961' : tone === 'success' ? '#70d594' : '#f5f6f8';
  api.overlay.simpleMode();
  api.overlay.setContent(`<p>${escapeHtml(message)}</p>`);
  api.overlay.setStyle(
    `p { color: ${color}; font: 600 18px -apple-system, BlinkMacSystemFont, sans-serif; margin-top: 40px; text-align: center; }`,
  );
  api.overlay.show();
  if (overlayHideTimer !== undefined) clearTimeout(overlayHideTimer);
  overlayHideTimer = setTimeout(() => {
    api.overlay.hide();
    overlayHideTimer = undefined;
  }, duration);
}

function postClipStatus(sidebar: Sidebar, payload: ClipStatusPayload): void {
  postToSidebar(sidebar, 'ffmpeg-status-out', payload);
}

function detectFfmpeg(api: IINA.IINAGlobal): string | undefined {
  return resolveFfmpegPath(api.preferences.get('ffmpeg_path'), (path) =>
    api.utils.fileInPath(path),
  );
}

function postFfmpegAvailability(api: IINA.IINAGlobal): void {
  const path = detectFfmpeg(api);
  postToSidebar(api.sidebar, 'is-ffmpeg-installed', {
    isInstalled: path !== undefined,
    path: path ?? '',
  });
}

function sourceHasAudio(api: IINA.IINAGlobal): boolean {
  try {
    const tracks = api.mpv.getNative<{ type?: string }[] | null>('track-list');
    return !Array.isArray(tracks) || tracks.some((track) => track.type === 'audio');
  } catch {
    return true;
  }
}

function postSourceInfo(api: IINA.IINAGlobal): void {
  postToSidebar(api.sidebar, 'source-info', { hasAudio: sourceHasAudio(api) });
}

function postCurrentTime(api: IINA.IINAGlobal): void {
  postToSidebar(api.sidebar, 'currentTime', { time: api.mpv.getNumber('time-pos') });
}

const MV_PATH = '/bin/mv';

/** Deletes the temporary file this plugin created for the current export, if it exists. */
function discardTempFile(api: IINA.IINAGlobal, tempPath: string): void {
  try {
    // Only ever delete a file whose name has exactly the shape of this plugin's temp files.
    if (isTempOutputPath(tempPath) && api.utils.fileInPath(tempPath)) api.file.delete(tempPath);
  } catch (error) {
    api.console.error(`Could not remove ${tempPath}: ${String(error)}`);
  }
}

async function processVideoClip(
  api: IINA.IINAGlobal,
  request: ProcessVideoClipPayload,
): Promise<void> {
  const ffmpegPath = detectFfmpeg(api);
  if (!ffmpegPath) {
    const message = 'FFmpeg was not found. Check Recorder preferences.';
    postClipStatus(api.sidebar, { status: false, message, tone: 'error' });
    displayOverlay(api, message, 'error');
    return;
  }

  const sourcePath = api.mpv.getString('path');
  if (!isLocalSourcePath(sourcePath)) {
    const message = 'Open a local video with a plain file path before creating a clip.';
    postClipStatus(api.sidebar, { status: false, message, tone: 'error' });
    displayOverlay(api, message, 'error');
    return;
  }

  // The sidebar lets the user type any time, so make sure the clip starts inside the video.
  const duration = api.mpv.getNumber('duration');
  if (
    Number.isFinite(duration) &&
    duration > 0 &&
    (timestampToSeconds(request.startPos) ?? 0) >= duration
  ) {
    const message = 'The clip starts after the end of the video.';
    postClipStatus(api.sidebar, { status: false, message, tone: 'error' });
    displayOverlay(api, message, 'error');
    return;
  }

  // Re-exporting the same video replaces the clip made earlier in this session.
  const replacing = clipSession !== undefined && clipSession.sourcePath === sourcePath;
  const outputPath =
    clipSession !== undefined && replacing
      ? clipSession.outputPath
      : createAvailableClipOutputPath(sourcePath, (path) => api.utils.fileInPath(path));
  const exists = (path: string): boolean => api.utils.fileInPath(path);
  const tempPath = createTempOutputPath(outputPath, exists);

  // Validate everything that will reach ffmpeg or mv before any process is started.
  const moveArguments = createMoveArguments(tempPath, outputPath, replacing);
  if (!moveArguments) {
    const message = 'This file name cannot be used safely; no clip was created.';
    postClipStatus(api.sidebar, { status: false, message, tone: 'error' });
    displayOverlay(api, message, 'error');
    return;
  }
  const args = createFfmpegArguments({ sourcePath, outputPath: tempPath, request });

  api.console.log(`FFmpeg found at ${ffmpegPath}; creating ${outputPath} via ${tempPath}`);
  postClipStatus(api.sidebar, {
    status: true,
    message: 'Creating your clip…',
    tone: 'neutral',
  });
  displayOverlay(api, 'Creating clip…');

  try {
    const result = await api.utils.exec(ffmpegPath, args);
    if (result.status !== 0) {
      discardTempFile(api, tempPath);
      const message = `FFmpeg stopped with error code ${result.status}.`;
      api.console.error(result.stderr || message);
      postClipStatus(api.sidebar, { status: false, message, tone: 'error' });
      displayOverlay(api, message, 'error');
      return;
    }

    // Replace only the clip this session made (-f); otherwise never overwrite anything (-n).
    const moved = await api.utils.exec(MV_PATH, moveArguments);
    if (moved.status !== 0 || exists(tempPath)) {
      discardTempFile(api, tempPath);
      const message = 'Could not save the clip: the destination file could not be written.';
      api.console.error(moved.stderr || message);
      postClipStatus(api.sidebar, { status: false, message, tone: 'error' });
      displayOverlay(api, message, 'error');
      return;
    }

    clipSession = { sourcePath, outputPath };
    const outputName = outputPath.slice(outputPath.lastIndexOf('/') + 1);
    const message = `${replacing ? 'Replaced' : 'Saved'} ${outputName}`;
    postClipStatus(api.sidebar, { status: false, message, tone: 'success', outputName });
    displayOverlay(api, message, 'success');
  } catch (error) {
    discardTempFile(api, tempPath);
    const message = `Could not create the clip: ${String(error)}`;
    api.console.error(message);
    postClipStatus(api.sidebar, { status: false, message, tone: 'error' });
    displayOverlay(api, message, 'error');
  }
}

function registerSidebarMessages(api: IINA.IINAGlobal): void {
  api.sidebar.onMessage('getStartTime', () => {
    postToSidebar(api.sidebar, 'startTime', { time: api.mpv.getNumber('time-pos') });
  });

  api.sidebar.onMessage('getEndTime', () => {
    postToSidebar(api.sidebar, 'endTime', { time: api.mpv.getNumber('time-pos') });
  });

  api.sidebar.onMessage('processVideoClip', (payload: unknown) => {
    if (!isProcessVideoClipPayload(payload)) {
      postClipStatus(api.sidebar, {
        status: false,
        message: 'Recorder received an invalid clip request.',
        tone: 'error',
      });
      return;
    }
    void processVideoClip(api, payload);
  });

  api.sidebar.onMessage('closeWindow', () => {
    clipSession = undefined;
    api.sidebar.hide();
  });
  api.sidebar.onMessage('requestCurrentTime', () => postCurrentTime(api));
  api.sidebar.onMessage('requestFfmpegCheck', () => postFfmpegAvailability(api));
  api.sidebar.onMessage('requestSourceInfo', () => postSourceInfo(api));
}

export function setupRecorder(api: IINA.IINAGlobal): void {
  let sidebarLoaded = false;
  const loadSidebar = (): void => {
    if (sidebarLoaded) return;
    api.sidebar.loadFile('dist/ui/window/index.html');
    registerSidebarMessages(api);
    sidebarLoaded = true;
  };

  const startRecorderMenuItem = api.menu.item(
    'Create Clip',
    () => {
      if (!api.core.window.loaded) return;
      loadSidebar();
      clipSession = undefined;
      api.sidebar.show();
      postCurrentTime(api);
      postFfmpegAvailability(api);
      postSourceInfo(api);
    },
    { keyBinding: 'Alt+Shift+r' },
  );

  api.menu.addItem(startRecorderMenuItem);

  // A different video starts a new session, and the audio availability may change.
  api.event.on('iina.file-loaded', () => {
    clipSession = undefined;
    postSourceInfo(api);
  });

  if (api.core.window.loaded) {
    loadSidebar();
  } else {
    api.event.on('iina.window-loaded', loadSidebar);
  }
}
