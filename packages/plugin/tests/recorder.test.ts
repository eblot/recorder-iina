import { describe, expect, it, vi } from 'vitest';
import { setupRecorder } from '../src/recorder';

type MenuAction = () => void;

function createApi(windowLoaded: boolean) {
  let isWindowLoaded = windowLoaded;
  let windowLoadedHandler: (() => void) | undefined;
  let menuAction: MenuAction | undefined;

  const sidebarMessageHandlers = new Map<string, (payload?: unknown) => void>();
  const onMessage = vi.fn((name: string, handler: (payload?: unknown) => void) => {
    sidebarMessageHandlers.set(name, handler);
  });
  const loadFile = vi.fn(() => sidebarMessageHandlers.clear());
  const showSidebar = vi.fn();
  const hideSidebar = vi.fn();
  const addMenuItem = vi.fn();
  const onEvent = vi.fn((event: string, handler: () => void) => {
    if (event === 'iina.window-loaded') windowLoadedHandler = handler;
    return 'event-id';
  });

  const api = {
    sidebar: {
      loadFile,
      onMessage,
      postMessage: vi.fn(),
      show: showSidebar,
      hide: hideSidebar,
    },
    menu: {
      item: vi.fn((_title: string, action: MenuAction) => {
        menuAction = action;
        return { title: 'Create Clip' };
      }),
      addItem: addMenuItem,
    },
    core: {
      window: {
        get loaded() {
          return isWindowLoaded;
        },
      },
    },
    event: {
      on: onEvent,
    },
    mpv: {
      getNumber: vi.fn(() => 12),
    },
    preferences: {
      get: vi.fn(() => ''),
    },
    utils: {
      fileInPath: vi.fn(() => false),
    },
  } as unknown as IINA.IINAGlobal;

  return {
    api,
    loadFile,
    onMessage,
    showSidebar,
    hideSidebar,
    addMenuItem,
    onEvent,
    setWindowLoaded: (loaded: boolean) => {
      isWindowLoaded = loaded;
    },
    getSidebarMessageNames: () => [...sidebarMessageHandlers.keys()],
    invokeSidebarMessage: (name: string, payload?: unknown) => {
      sidebarMessageHandlers.get(name)?.(payload);
    },
    getWindowLoadedHandler: () => windowLoadedHandler,
    getMenuAction: () => menuAction,
  };
}

describe('setupRecorder', () => {
  it('registers the menu immediately and waits for the player window before loading the sidebar', () => {
    const recorder = createApi(false);

    setupRecorder(recorder.api);

    expect(recorder.addMenuItem).toHaveBeenCalledOnce();
    expect(recorder.loadFile).not.toHaveBeenCalled();
    expect(recorder.onMessage).not.toHaveBeenCalled();
    expect(recorder.onEvent).toHaveBeenCalledWith('iina.window-loaded', expect.any(Function));

    recorder.setWindowLoaded(true);
    recorder.getWindowLoadedHandler()?.();
    recorder.getWindowLoadedHandler()?.();

    expect(recorder.loadFile).toHaveBeenCalledOnce();
    expect(recorder.loadFile).toHaveBeenCalledWith('dist/ui/window/index.html');
    expect(recorder.getSidebarMessageNames()).toEqual([
      'getStartTime',
      'getEndTime',
      'processVideoClip',
      'closeWindow',
      'requestCurrentTime',
      'requestFfmpegCheck',
      'requestSourceInfo',
    ]);

    recorder.invokeSidebarMessage('closeWindow');
    expect(recorder.hideSidebar).toHaveBeenCalledOnce();
  });

  it('loads the sidebar immediately when plugins are reloaded into an existing window', () => {
    const recorder = createApi(true);

    setupRecorder(recorder.api);

    expect(recorder.addMenuItem).toHaveBeenCalledOnce();
    expect(recorder.loadFile).toHaveBeenCalledOnce();
    expect(recorder.onEvent).not.toHaveBeenCalledWith('iina.window-loaded', expect.anything());
  });

  it('does not access the sidebar from the menu action until the player window is loaded', () => {
    const recorder = createApi(false);

    setupRecorder(recorder.api);
    recorder.getMenuAction()?.();

    expect(recorder.loadFile).not.toHaveBeenCalled();
    expect(recorder.showSidebar).not.toHaveBeenCalled();

    recorder.setWindowLoaded(true);
    recorder.getMenuAction()?.();
    recorder.getWindowLoadedHandler()?.();

    expect(recorder.loadFile).toHaveBeenCalledOnce();
    expect(recorder.showSidebar).toHaveBeenCalledOnce();
  });
});

describe('clip sessions', () => {
  const request = {
    startPos: '00:00:01',
    endPos: '00:00:05',
    mode: 'copy',
    codec: 'h264',
    quality: 'balanced',
    speed: 'medium',
    maxHeight: null,
    hwaccel: false,
    verticalCrop: false,
    audio: { channels: 'stereo', sampleRate: 48_000 },
  };

  interface ClipApiOptions {
    ffmpegStatus?: number;
    /** Simulates `mv -n` declining to overwrite: it exits 0 but leaves the source in place. */
    mvLeavesSource?: boolean;
    /** What mpv reports as `filename`; defaults to the source's real base name. */
    filename?: string;
    /** Length of the video in seconds as reported by mpv (0 = unknown). */
    duration?: number;
    /** Current playback position as reported by mpv. */
    position?: number;
  }

  function createClipApi(options: ClipApiOptions = {}) {
    const handlers = new Map<string, (payload?: unknown) => void>();
    const existing = new Set<string>(['/opt/homebrew/bin/ffmpeg', '/Movies/other_clip.mp4']);
    let source = '/Movies/demo.mp4';
    const exec = vi.fn(async (file: string, args: string[]) => {
      if (file === '/bin/mv') {
        if (!options.mvLeavesSource) {
          existing.delete(args[args.length - 2] ?? '');
          existing.add(args[args.length - 1] ?? '');
        }
        return { status: 0, stdout: '', stderr: '' };
      }
      const status = options.ffmpegStatus ?? 0;
      // A failing ffmpeg typically leaves a partial output file behind.
      existing.add(args[args.length - 1] ?? '');
      return { status, stdout: '', stderr: status === 0 ? '' : 'boom' };
    });
    const deleteFile = vi.fn((path: string) => existing.delete(path));
    const postMessage = vi.fn();
    let fileLoaded: (() => void) | undefined;

    const api = {
      sidebar: {
        loadFile: vi.fn(),
        onMessage: (name: string, handler: (payload?: unknown) => void) => {
          handlers.set(name, handler);
        },
        postMessage,
        show: vi.fn(),
        hide: vi.fn(),
      },
      menu: { item: vi.fn(() => ({})), addItem: vi.fn() },
      overlay: {
        simpleMode: vi.fn(),
        setContent: vi.fn(),
        setStyle: vi.fn(),
        show: vi.fn(),
        hide: vi.fn(),
      },
      core: { window: { loaded: true }, pause: vi.fn(), resume: vi.fn() },
      event: {
        on: vi.fn((name: string, handler: () => void) => {
          if (name === 'iina.file-loaded') fileLoaded = handler;
          return 'id';
        }),
      },
      mpv: {
        getNumber: vi.fn((name: string) =>
          name === 'duration' ? (options.duration ?? 0) : (options.position ?? 0),
        ),
        getString: vi.fn((name: string) =>
          name === 'path' ? source : (options.filename ?? source.split('/').pop() ?? ''),
        ),
        getNative: vi.fn(() => [{ type: 'video' }]),
      },
      preferences: { get: vi.fn(() => '') },
      utils: { fileInPath: vi.fn((path: string) => existing.has(path)), exec },
      file: { delete: deleteFile },
      console: { log: vi.fn(), error: vi.fn() },
    } as unknown as IINA.IINAGlobal;

    setupRecorder(api);
    fileLoaded?.(); // the session state is module-level: start every test from a clean one

    const pause = (api as unknown as { core: { pause: () => void } }).core.pause;
    const ffmpegCalls = () => exec.mock.calls.filter(([file]) => file !== '/bin/mv');
    const mvCalls = () => exec.mock.calls.filter(([file]) => file === '/bin/mv');
    return {
      pause,
      postMessage,
      deleteFile,
      existing,
      send: (name: string, payload?: unknown) => handlers.get(name)?.(payload),
      setSource: (path: string) => {
        source = path;
      },
      loadFile: () => fileLoaded?.(),
      flush: () => new Promise((resolve) => setTimeout(resolve, 0)),
      ffmpegCalls,
      mvCalls,
      tempOf: (call: number) => ffmpegCalls()[call]?.[1].at(-1),
      mvOf: (call: number) => mvCalls()[call]?.[1],
    };
  }

  it('writes to a hidden temp file beside the clip, then moves it into place', async () => {
    const clip = createClipApi();

    clip.send('processVideoClip', request);
    await clip.flush();

    expect(clip.tempOf(0)).toMatch(/^\/Movies\/\.demo_clip\.partial-[0-9a-f]{16}\.mp4$/);
    expect(clip.mvOf(0)).toEqual([
      '-n',
      '--',
      expect.stringMatching(/^\/Movies\/\.demo_clip\.partial-[0-9a-f]{16}\.mp4$/),
      '/Movies/demo_clip.mp4',
    ]);
    expect(clip.existing.has('/Movies/demo_clip.mp4')).toBe(true);
    expect([...clip.existing].filter((path) => path.includes('.partial-'))).toEqual([]);
  });

  it('replaces only its own clip when exporting the same video again', async () => {
    const clip = createClipApi();

    clip.send('processVideoClip', request);
    await clip.flush();
    clip.send('processVideoClip', request);
    await clip.flush();

    expect(clip.mvOf(0)?.[0]).toBe('-n');
    expect(clip.mvOf(1)).toEqual([
      '-f',
      '--',
      expect.stringMatching(/^\/Movies\/\.demo_clip\.partial-[0-9a-f]{16}\.mp4$/),
      '/Movies/demo_clip.mp4',
    ]);
    expect(clip.postMessage).toHaveBeenLastCalledWith(
      'ffmpeg-status-out',
      expect.objectContaining({ tone: 'success', message: 'Replaced demo_clip.mp4' }),
    );
  });

  it('keeps the sidebar open and reports the clip name after an export', async () => {
    const clip = createClipApi();

    clip.send('processVideoClip', request);
    await clip.flush();

    expect(clip.postMessage).toHaveBeenLastCalledWith(
      'ffmpeg-status-out',
      expect.objectContaining({ status: false, tone: 'success', outputName: 'demo_clip.mp4' }),
    );
  });

  it('leaves a previous clip untouched and removes the temp file when ffmpeg fails', async () => {
    const good = createClipApi();
    good.send('processVideoClip', request);
    await good.flush();

    const failing = createClipApi({ ffmpegStatus: 1 });
    failing.send('processVideoClip', request);
    await failing.flush();

    expect(failing.mvCalls()).toHaveLength(0);
    expect(failing.deleteFile).toHaveBeenCalledWith(
      expect.stringMatching(/^\/Movies\/\.demo_clip\.partial-[0-9a-f]{16}\.mp4$/),
    );
    expect(failing.postMessage).toHaveBeenLastCalledWith(
      'ffmpeg-status-out',
      expect.objectContaining({ status: false, tone: 'error' }),
    );
  });

  it('never overwrites a file it did not create', async () => {
    const clip = createClipApi();
    clip.setSource('/Movies/other.mp4');
    // /Movies/other_clip.mp4 already exists and was not made by this session.
    clip.send('processVideoClip', request);
    await clip.flush();

    expect(clip.mvOf(0)).toEqual([
      '-n',
      '--',
      expect.stringMatching(/^\/Movies\/\.other_clip_2\.partial-[0-9a-f]{16}\.mp4$/),
      '/Movies/other_clip_2.mp4',
    ]);
    expect(clip.existing.has('/Movies/other_clip.mp4')).toBe(true);
  });

  it('reports an error and cleans up when the destination cannot be written', async () => {
    const clip = createClipApi({ mvLeavesSource: true });

    clip.send('processVideoClip', request);
    await clip.flush();

    expect(clip.deleteFile).toHaveBeenCalledWith(
      expect.stringMatching(/^\/Movies\/\.demo_clip\.partial-[0-9a-f]{16}\.mp4$/),
    );
    expect(clip.postMessage).toHaveBeenLastCalledWith(
      'ffmpeg-status-out',
      expect.objectContaining({ status: false, tone: 'error' }),
    );
  });

  it('starts a new numbered clip after the sidebar is closed', async () => {
    const clip = createClipApi();

    clip.send('processVideoClip', request);
    await clip.flush();
    clip.send('closeWindow');
    clip.send('processVideoClip', request);
    await clip.flush();

    expect(clip.mvOf(1)).toEqual([
      '-n',
      '--',
      expect.stringMatching(/^\/Movies\/\.demo_clip_2\.partial-[0-9a-f]{16}\.mp4$/),
      '/Movies/demo_clip_2.mp4',
    ]);
  });

  it('starts a new clip when a different video is loaded', async () => {
    const clip = createClipApi();

    clip.send('processVideoClip', request);
    await clip.flush();
    clip.setSource('/Movies/next.mp4');
    clip.loadFile();
    clip.send('processVideoClip', request);
    await clip.flush();

    expect(clip.mvOf(1)).toEqual([
      '-n',
      '--',
      expect.stringMatching(/^\/Movies\/\.next_clip\.partial-[0-9a-f]{16}\.mp4$/),
      '/Movies/next_clip.mp4',
    ]);
  });

  it.each([
    ['a newline', '/Movies/evil\n.mp4'],
    ['a parent directory segment', '/Movies/../etc/evil.mp4'],
    ['a relative path', 'Movies/evil.mp4'],
    ['a NUL byte', '/Movies/evil\u0000.mp4'],
    ['a URL', 'https://example.com/evil.mp4'],
  ])('starts no process at all for a source path containing %s', async (_name, path) => {
    const clip = createClipApi();
    clip.setSource(path);

    clip.send('processVideoClip', request);
    await clip.flush();

    expect(clip.ffmpegCalls()).toHaveLength(0);
    expect(clip.mvCalls()).toHaveLength(0);
    expect(clip.deleteFile).not.toHaveBeenCalled();
    expect(clip.postMessage).toHaveBeenLastCalledWith(
      'ffmpeg-status-out',
      expect.objectContaining({ status: false, tone: 'error' }),
    );
  });

  it('ignores the mpv filename, so it cannot redirect the output elsewhere', async () => {
    const clip = createClipApi({ filename: '../../etc/evil' });

    clip.send('processVideoClip', request);
    await clip.flush();

    expect(clip.mvOf(0)?.at(-1)).toBe('/Movies/demo_clip.mp4');
  });

  it('captures the start and end from the playhead without pausing playback', () => {
    const clip = createClipApi({ position: 42 });

    clip.send('getStartTime');
    clip.send('getEndTime');

    expect(clip.postMessage).toHaveBeenCalledWith('startTime', { time: 42 });
    expect(clip.postMessage).toHaveBeenCalledWith('endTime', { time: 42 });
    expect(clip.pause).not.toHaveBeenCalled();
  });

  it('refuses a clip that starts after the end of the video', async () => {
    const clip = createClipApi({ duration: 10 });

    clip.send('processVideoClip', { ...request, startPos: '00:00:20', endPos: '00:00:30' });
    await clip.flush();

    expect(clip.ffmpegCalls()).toHaveLength(0);
    expect(clip.postMessage).toHaveBeenLastCalledWith(
      'ffmpeg-status-out',
      expect.objectContaining({ status: false, tone: 'error' }),
    );
  });

  it('allows an end past the end of the video, ffmpeg just stops there', async () => {
    const clip = createClipApi({ duration: 10 });

    clip.send('processVideoClip', { ...request, startPos: '00:00:05', endPos: '00:00:30' });
    await clip.flush();

    expect(clip.ffmpegCalls()).toHaveLength(1);
  });
});
