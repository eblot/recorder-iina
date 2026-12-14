"use strict";
(() => {
  // packages/contracts/src/index.ts
  var VIDEO_QUALITIES = [
    "best",
    "high",
    "balanced",
    "small",
    "tiny"
  ];
  var QUALITY_VALUES = {
    h264: { best: 14, high: 18, balanced: 23, small: 28, tiny: 33 },
    h265: { best: 16, high: 20, balanced: 25, small: 30, tiny: 35 },
    av1: { best: 20, high: 26, balanced: 34, small: 42, tiny: 50 },
    videotoolbox: { best: 92, high: 80, balanced: 65, small: 50, tiny: 35 }
  };
  function usesHardwareEncoder(codec, hwaccel) {
    return hwaccel && codec !== "av1";
  }
  function qualityValue(codec, hardware, quality) {
    return QUALITY_VALUES[hardware ? "videotoolbox" : codec][quality];
  }

  // packages/plugin/src/ffmpeg.ts
  var FFMPEG_FALLBACK_PATHS = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"];
  var CLIP_MODES = ["copy", "encode"];
  var VIDEO_CODECS = ["h264", "h265", "av1"];
  var ENCODE_SPEEDS = ["fast", "medium", "slow"];
  var MAX_HEIGHTS = [2160, 1440, 1080, 720, 480, null];
  var AUDIO_CHANNELS = ["none", "mono", "stereo"];
  var AUDIO_SAMPLE_RATES = [44100, 48e3];
  function resolveFfmpegPath(preferredPath, fileInPath) {
    const preferred = typeof preferredPath === "string" ? preferredPath.trim() : "";
    const candidates = [preferred, ...FFMPEG_FALLBACK_PATHS];
    return candidates.find((candidate) => candidate.length > 0 && fileInPath(candidate));
  }
  var CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
  var MAX_PATH_LENGTH = 1024;
  function isSafeAbsolutePath(path) {
    if (typeof path !== "string" || path.length < 2 || path.length > MAX_PATH_LENGTH) return false;
    if (!path.startsWith("/") || CONTROL_CHARACTERS.test(path)) return false;
    return path.slice(1).split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
  }
  function isLocalSourcePath(sourcePath) {
    return isSafeAbsolutePath(sourcePath) && !sourcePath.includes("://");
  }
  function splitPath(path) {
    const slash = path.lastIndexOf("/");
    return { directory: path.slice(0, slash + 1), name: path.slice(slash + 1) };
  }
  function timestampToSeconds(timestamp) {
    const match = /^(\d+):([0-5]\d):([0-5]\d)$/.exec(timestamp);
    if (!match) return void 0;
    const [, hours, minutes, seconds] = match;
    if (hours === void 0 || minutes === void 0 || seconds === void 0) return void 0;
    return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
  }
  function isValidClipRange(startPosition, endPosition) {
    const start = timestampToSeconds(startPosition);
    const end = timestampToSeconds(endPosition);
    return start !== void 0 && end !== void 0 && end > start;
  }
  function isOneOf(allowed, value) {
    return allowed.includes(value);
  }
  function isProcessVideoClipPayload(value) {
    if (typeof value !== "object" || value === null) return false;
    const payload = value;
    const audio = payload.audio;
    return typeof payload.startPos === "string" && typeof payload.endPos === "string" && isValidClipRange(payload.startPos, payload.endPos) && isOneOf(CLIP_MODES, payload.mode) && isOneOf(VIDEO_CODECS, payload.codec) && isOneOf(VIDEO_QUALITIES, payload.quality) && isOneOf(ENCODE_SPEEDS, payload.speed) && isOneOf(MAX_HEIGHTS, payload.maxHeight) && typeof payload.hwaccel === "boolean" && typeof payload.verticalCrop === "boolean" && typeof audio === "object" && audio !== null && isOneOf(AUDIO_CHANNELS, audio.channels) && isOneOf(AUDIO_SAMPLE_RATES, audio.sampleRate);
  }
  function createClipOutputPath(sourcePath) {
    const { directory, name } = splitPath(sourcePath);
    const lastDot = name.lastIndexOf(".");
    const basename = (lastDot > 0 ? name.slice(0, lastDot) : name).trim() || "clip";
    return `${directory}${basename}_clip.mp4`;
  }
  function createAvailableClipOutputPath(sourcePath, fileExists) {
    const preferredPath = createClipOutputPath(sourcePath);
    if (!fileExists(preferredPath)) return preferredPath;
    const stem = preferredPath.slice(0, -".mp4".length);
    let index = 2;
    while (fileExists(`${stem}_${index}.mp4`)) index += 1;
    return `${stem}_${index}.mp4`;
  }
  var X26X_PRESET = { fast: "fast", medium: "medium", slow: "slow" };
  var SVTAV1_PRESET = { fast: "10", medium: "8", slow: "6" };
  function createVideoFilter(request) {
    const filters = [];
    if (request.verticalCrop) filters.push("crop=w=ih*(9/16):h=ih:x=(iw-ow)/2:y=0");
    if (request.maxHeight !== null) filters.push(`scale=-2:min(${request.maxHeight}\\,ih)`);
    filters.push("format=yuv420p");
    return filters.join(",");
  }
  function createVideoEncoderArguments(request) {
    if (request.mode === "copy") return ["-c:v", "copy", "-avoid_negative_ts", "make_zero"];
    const args = ["-vf", createVideoFilter(request)];
    const hardware = usesHardwareEncoder(request.codec, request.hwaccel);
    const value = String(qualityValue(request.codec, hardware, request.quality));
    if (request.codec === "h264") {
      args.push(
        ...hardware ? ["-c:v", "h264_videotoolbox", "-q:v", value] : ["-c:v", "libx264", "-crf", value, "-preset", X26X_PRESET[request.speed]]
      );
    } else if (request.codec === "h265") {
      args.push(
        ...hardware ? ["-c:v", "hevc_videotoolbox", "-q:v", value] : ["-c:v", "libx265", "-crf", value, "-preset", X26X_PRESET[request.speed]],
        "-tag:v",
        "hvc1"
      );
    } else {
      args.push("-c:v", "libsvtav1", "-crf", value, "-preset", SVTAV1_PRESET[request.speed]);
    }
    return args;
  }
  function createAudioArguments(request) {
    const { channels, sampleRate } = request.audio;
    if (channels === "none") return ["-an"];
    return [
      "-c:a",
      "aac",
      "-ac",
      channels === "mono" ? "1" : "2",
      "-ar",
      String(sampleRate),
      "-b:a",
      channels === "mono" ? "96k" : "160k"
    ];
  }
  var TEMP_NAME = /^\.[^/]+\.partial-[0-9a-f]{16}\.mp4$/;
  var CLIP_NAME = /^[^/]+_clip(?:_[0-9]+)?\.mp4$/;
  function randomHex(length = 16) {
    let result = "";
    while (result.length < length) result += Math.floor(Math.random() * 16).toString(16);
    return result;
  }
  function isTempOutputPath(path) {
    return isSafeAbsolutePath(path) && TEMP_NAME.test(splitPath(path).name);
  }
  function createTempOutputPath(outputPath, fileExists, random = randomHex) {
    const { directory, name } = splitPath(outputPath);
    const stem = name.slice(0, -".mp4".length);
    for (; ; ) {
      const candidate = `${directory}.${stem}.partial-${random()}.mp4`;
      if (!fileExists(candidate)) return candidate;
    }
  }
  function createMoveArguments(tempPath, outputPath, replacing) {
    if (!isTempOutputPath(tempPath) || !isSafeAbsolutePath(outputPath)) return void 0;
    const temp = splitPath(tempPath);
    const output = splitPath(outputPath);
    if (temp.directory !== output.directory || !CLIP_NAME.test(output.name)) return void 0;
    const tempPrefix = `.${output.name.slice(0, -".mp4".length)}.partial-`;
    if (!temp.name.startsWith(tempPrefix) || !/^[0-9a-f]{16}\.mp4$/.test(temp.name.slice(tempPrefix.length))) {
      return void 0;
    }
    return [replacing ? "-f" : "-n", "--", tempPath, outputPath];
  }
  function createFfmpegArguments(options) {
    const { request } = options;
    const start = timestampToSeconds(request.startPos) ?? 0;
    const end = timestampToSeconds(request.endPos) ?? start;
    const args = ["-nostdin", "-n"];
    if (request.mode === "encode" && usesHardwareEncoder(request.codec, request.hwaccel)) {
      args.push("-hwaccel", "videotoolbox");
    }
    args.push(
      "-ss",
      request.startPos,
      "-protocol_whitelist",
      "file",
      "-i",
      options.sourcePath,
      "-t",
      String(end - start),
      "-map",
      "0:v:0"
    );
    if (request.audio.channels !== "none") args.push("-map", "0:a:0?");
    args.push(
      "-sn",
      "-dn",
      ...createVideoEncoderArguments(request),
      ...createAudioArguments(request)
    );
    args.push("-movflags", "+faststart", options.outputPath);
    return args;
  }

  // packages/plugin/src/recorder.ts
  var overlayHideTimer;
  var clipSession;
  function postToSidebar(sidebar, name, payload) {
    sidebar.postMessage(name, payload);
  }
  function escapeHtml(value) {
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
  }
  function displayOverlay(api, message, tone = "neutral", duration = 3e3) {
    const color = tone === "error" ? "#ff6961" : tone === "success" ? "#70d594" : "#f5f6f8";
    api.overlay.simpleMode();
    api.overlay.setContent(`<p>${escapeHtml(message)}</p>`);
    api.overlay.setStyle(
      `p { color: ${color}; font: 600 18px -apple-system, BlinkMacSystemFont, sans-serif; margin-top: 40px; text-align: center; }`
    );
    api.overlay.show();
    if (overlayHideTimer !== void 0) clearTimeout(overlayHideTimer);
    overlayHideTimer = setTimeout(() => {
      api.overlay.hide();
      overlayHideTimer = void 0;
    }, duration);
  }
  function postClipStatus(sidebar, payload) {
    postToSidebar(sidebar, "ffmpeg-status-out", payload);
  }
  function detectFfmpeg(api) {
    return resolveFfmpegPath(
      api.preferences.get("ffmpeg_path"),
      (path) => api.utils.fileInPath(path)
    );
  }
  function postFfmpegAvailability(api) {
    const path = detectFfmpeg(api);
    postToSidebar(api.sidebar, "is-ffmpeg-installed", {
      isInstalled: path !== void 0,
      path: path ?? ""
    });
  }
  function sourceHasAudio(api) {
    try {
      const tracks = api.mpv.getNative("track-list");
      return !Array.isArray(tracks) || tracks.some((track) => track.type === "audio");
    } catch {
      return true;
    }
  }
  function postSourceInfo(api) {
    postToSidebar(api.sidebar, "source-info", { hasAudio: sourceHasAudio(api) });
  }
  function postCurrentTime(api) {
    postToSidebar(api.sidebar, "currentTime", { time: api.mpv.getNumber("time-pos") });
  }
  var MV_PATH = "/bin/mv";
  function discardTempFile(api, tempPath) {
    try {
      if (isTempOutputPath(tempPath) && api.utils.fileInPath(tempPath)) api.file.delete(tempPath);
    } catch (error) {
      api.console.error(`Could not remove ${tempPath}: ${String(error)}`);
    }
  }
  async function processVideoClip(api, request) {
    const ffmpegPath = detectFfmpeg(api);
    if (!ffmpegPath) {
      const message = "FFmpeg was not found. Check Recorder preferences.";
      postClipStatus(api.sidebar, { status: false, message, tone: "error" });
      displayOverlay(api, message, "error");
      return;
    }
    const sourcePath = api.mpv.getString("path");
    if (!isLocalSourcePath(sourcePath)) {
      const message = "Open a local video with a plain file path before creating a clip.";
      postClipStatus(api.sidebar, { status: false, message, tone: "error" });
      displayOverlay(api, message, "error");
      return;
    }
    const duration = api.mpv.getNumber("duration");
    if (Number.isFinite(duration) && duration > 0 && (timestampToSeconds(request.startPos) ?? 0) >= duration) {
      const message = "The clip starts after the end of the video.";
      postClipStatus(api.sidebar, { status: false, message, tone: "error" });
      displayOverlay(api, message, "error");
      return;
    }
    const replacing = clipSession !== void 0 && clipSession.sourcePath === sourcePath;
    const outputPath = clipSession !== void 0 && replacing ? clipSession.outputPath : createAvailableClipOutputPath(sourcePath, (path) => api.utils.fileInPath(path));
    const exists = (path) => api.utils.fileInPath(path);
    const tempPath = createTempOutputPath(outputPath, exists);
    const moveArguments = createMoveArguments(tempPath, outputPath, replacing);
    if (!moveArguments) {
      const message = "This file name cannot be used safely; no clip was created.";
      postClipStatus(api.sidebar, { status: false, message, tone: "error" });
      displayOverlay(api, message, "error");
      return;
    }
    const args = createFfmpegArguments({ sourcePath, outputPath: tempPath, request });
    api.console.log(`FFmpeg found at ${ffmpegPath}; creating ${outputPath} via ${tempPath}`);
    postClipStatus(api.sidebar, {
      status: true,
      message: "Creating your clip…",
      tone: "neutral"
    });
    displayOverlay(api, "Creating clip…");
    try {
      const result = await api.utils.exec(ffmpegPath, args);
      if (result.status !== 0) {
        discardTempFile(api, tempPath);
        const message2 = `FFmpeg stopped with error code ${result.status}.`;
        api.console.error(result.stderr || message2);
        postClipStatus(api.sidebar, { status: false, message: message2, tone: "error" });
        displayOverlay(api, message2, "error");
        return;
      }
      const moved = await api.utils.exec(MV_PATH, moveArguments);
      if (moved.status !== 0 || exists(tempPath)) {
        discardTempFile(api, tempPath);
        const message2 = "Could not save the clip: the destination file could not be written.";
        api.console.error(moved.stderr || message2);
        postClipStatus(api.sidebar, { status: false, message: message2, tone: "error" });
        displayOverlay(api, message2, "error");
        return;
      }
      clipSession = { sourcePath, outputPath };
      const outputName = outputPath.slice(outputPath.lastIndexOf("/") + 1);
      const message = `${replacing ? "Replaced" : "Saved"} ${outputName}`;
      postClipStatus(api.sidebar, { status: false, message, tone: "success", outputName });
      displayOverlay(api, message, "success");
    } catch (error) {
      discardTempFile(api, tempPath);
      const message = `Could not create the clip: ${String(error)}`;
      api.console.error(message);
      postClipStatus(api.sidebar, { status: false, message, tone: "error" });
      displayOverlay(api, message, "error");
    }
  }
  function registerSidebarMessages(api) {
    api.sidebar.onMessage("getStartTime", () => {
      postToSidebar(api.sidebar, "startTime", { time: api.mpv.getNumber("time-pos") });
    });
    api.sidebar.onMessage("getEndTime", () => {
      postToSidebar(api.sidebar, "endTime", { time: api.mpv.getNumber("time-pos") });
    });
    api.sidebar.onMessage("processVideoClip", (payload) => {
      if (!isProcessVideoClipPayload(payload)) {
        postClipStatus(api.sidebar, {
          status: false,
          message: "Recorder received an invalid clip request.",
          tone: "error"
        });
        return;
      }
      void processVideoClip(api, payload);
    });
    api.sidebar.onMessage("closeWindow", () => {
      clipSession = void 0;
      api.sidebar.hide();
    });
    api.sidebar.onMessage("requestCurrentTime", () => postCurrentTime(api));
    api.sidebar.onMessage("requestFfmpegCheck", () => postFfmpegAvailability(api));
    api.sidebar.onMessage("requestSourceInfo", () => postSourceInfo(api));
  }
  function setupRecorder(api) {
    let sidebarLoaded = false;
    const loadSidebar = () => {
      if (sidebarLoaded) return;
      api.sidebar.loadFile("dist/ui/window/index.html");
      registerSidebarMessages(api);
      sidebarLoaded = true;
    };
    const startRecorderMenuItem = api.menu.item(
      "Create Clip",
      () => {
        if (!api.core.window.loaded) return;
        loadSidebar();
        clipSession = void 0;
        api.sidebar.show();
        postCurrentTime(api);
        postFfmpegAvailability(api);
        postSourceInfo(api);
      },
      { keyBinding: "Alt+Shift+r" }
    );
    api.menu.addItem(startRecorderMenuItem);
    api.event.on("iina.file-loaded", () => {
      clipSession = void 0;
      postSourceInfo(api);
    });
    if (api.core.window.loaded) {
      loadSidebar();
    } else {
      api.event.on("iina.window-loaded", loadSidebar);
    }
  }

  // packages/plugin/src/index.ts
  setupRecorder(iina);
})();
