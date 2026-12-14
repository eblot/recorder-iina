"use strict";
(() => {
  // packages/plugin/src/ffmpeg.ts
  var FFMPEG_FALLBACK_PATHS = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"];
  var CLIP_MODES = ["copy", "encode"];
  var VIDEO_CODECS = ["h264", "h265", "av1"];
  var VIDEO_QUALITIES = ["high", "balanced", "small"];
  var MAX_HEIGHTS = [2160, 1440, 1080, 720, 480, null];
  var AUDIO_CHANNELS = ["stereo", "mono"];
  var AUDIO_SAMPLE_RATES = [44100, 48e3];
  function resolveFfmpegPath(preferredPath, fileInPath) {
    const preferred = typeof preferredPath === "string" ? preferredPath.trim() : "";
    const candidates = [preferred, ...FFMPEG_FALLBACK_PATHS];
    return candidates.find((candidate) => candidate.length > 0 && fileInPath(candidate));
  }
  function isLocalSourcePath(sourcePath) {
    return sourcePath.startsWith("/") && !sourcePath.includes("://");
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
    return typeof payload.startPos === "string" && typeof payload.endPos === "string" && isValidClipRange(payload.startPos, payload.endPos) && isOneOf(CLIP_MODES, payload.mode) && isOneOf(VIDEO_CODECS, payload.codec) && isOneOf(VIDEO_QUALITIES, payload.quality) && isOneOf(MAX_HEIGHTS, payload.maxHeight) && typeof payload.hwaccel === "boolean" && typeof payload.verticalCrop === "boolean" && typeof audio === "object" && audio !== null && typeof audio.enabled === "boolean" && isOneOf(AUDIO_CHANNELS, audio.channels) && isOneOf(AUDIO_SAMPLE_RATES, audio.sampleRate);
  }
  function createClipOutputPath(sourcePath, filename) {
    const lastSlash = sourcePath.lastIndexOf("/");
    const directory = lastSlash >= 0 ? sourcePath.slice(0, lastSlash) : "";
    const lastDot = filename.lastIndexOf(".");
    const basename = (lastDot > 0 ? filename.slice(0, lastDot) : filename).trim() || "clip";
    const outputName = `${basename}_clip.mp4`;
    return directory ? `${directory}/${outputName}` : lastSlash === 0 ? `/${outputName}` : outputName;
  }
  function createAvailableClipOutputPath(sourcePath, filename, fileExists) {
    const preferredPath = createClipOutputPath(sourcePath, filename);
    if (!fileExists(preferredPath)) return preferredPath;
    const stem = preferredPath.slice(0, -".mp4".length);
    let index = 2;
    while (fileExists(`${stem}_${index}.mp4`)) index += 1;
    return `${stem}_${index}.mp4`;
  }
  var CRF = {
    h264: { high: "18", balanced: "23", small: "28" },
    h265: { high: "20", balanced: "25", small: "30" },
    av1: { high: "26", balanced: "34", small: "42" }
  };
  var VIDEOTOOLBOX_QUALITY = {
    high: "80",
    balanced: "65",
    small: "50"
  };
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
    const hardware = request.hwaccel && request.codec !== "av1";
    if (request.codec === "h264") {
      args.push(
        ...hardware ? ["-c:v", "h264_videotoolbox", "-q:v", VIDEOTOOLBOX_QUALITY[request.quality]] : ["-c:v", "libx264", "-crf", CRF.h264[request.quality]]
      );
    } else if (request.codec === "h265") {
      args.push(
        ...hardware ? ["-c:v", "hevc_videotoolbox", "-q:v", VIDEOTOOLBOX_QUALITY[request.quality]] : ["-c:v", "libx265", "-crf", CRF.h265[request.quality]],
        "-tag:v",
        "hvc1"
      );
    } else {
      args.push("-c:v", "libsvtav1", "-crf", CRF.av1[request.quality], "-preset", "8");
    }
    return args;
  }
  function createAudioArguments(request) {
    const { enabled, channels, sampleRate } = request.audio;
    if (!enabled) return ["-an"];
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
  function createFfmpegArguments(options) {
    const { request } = options;
    const start = timestampToSeconds(request.startPos) ?? 0;
    const end = timestampToSeconds(request.endPos) ?? start;
    const args = ["-nostdin", "-n"];
    if (request.mode === "encode" && request.hwaccel && request.codec !== "av1") {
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
    if (request.audio.enabled) args.push("-map", "0:a:0?");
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
  function postCurrentTime(api) {
    postToSidebar(api.sidebar, "currentTime", { time: api.mpv.getNumber("time-pos") });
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
    const filename = api.mpv.getString("filename");
    if (!filename || !isLocalSourcePath(sourcePath)) {
      const message = "Open a local video before creating a clip.";
      postClipStatus(api.sidebar, { status: false, message, tone: "error" });
      displayOverlay(api, message, "error");
      return;
    }
    const outputPath = createAvailableClipOutputPath(
      sourcePath,
      filename,
      (path) => api.utils.fileInPath(path)
    );
    const args = createFfmpegArguments({ sourcePath, outputPath, request });
    api.console.log(`FFmpeg found at ${ffmpegPath}; creating ${outputPath}`);
    postClipStatus(api.sidebar, {
      status: true,
      message: "Creating your clip…",
      tone: "neutral"
    });
    displayOverlay(api, "Creating clip…");
    try {
      const result = await api.utils.exec(ffmpegPath, args);
      if (result.status !== 0) {
        const message2 = `FFmpeg stopped with error code ${result.status}.`;
        api.console.error(result.stderr || message2);
        postClipStatus(api.sidebar, { status: false, message: message2, tone: "error" });
        displayOverlay(api, message2, "error");
        return;
      }
      const lastSlash = outputPath.lastIndexOf("/");
      const outputDirectory = lastSlash >= 0 ? outputPath.slice(0, lastSlash) : "the video folder";
      const message = `Clip saved in ${outputDirectory}`;
      postClipStatus(api.sidebar, { status: false, message, tone: "success" });
      displayOverlay(api, message, "success");
      api.sidebar.hide();
      api.core.resume();
    } catch (error) {
      const message = `Could not create the clip: ${String(error)}`;
      api.console.error(message);
      postClipStatus(api.sidebar, { status: false, message, tone: "error" });
      displayOverlay(api, message, "error");
    }
  }
  function registerSidebarMessages(api) {
    api.sidebar.onMessage("getEndTime", () => {
      postToSidebar(api.sidebar, "endTime", { time: api.mpv.getNumber("time-pos") });
      api.core.pause();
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
    api.sidebar.onMessage("closeWindow", () => api.sidebar.hide());
    api.sidebar.onMessage("requestCurrentTime", () => postCurrentTime(api));
    api.sidebar.onMessage("requestFfmpegCheck", () => postFfmpegAvailability(api));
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
      "Start Clipping",
      () => {
        if (!api.core.window.loaded) return;
        loadSidebar();
        api.sidebar.show();
        postCurrentTime(api);
        postFfmpegAvailability(api);
      },
      { keyBinding: "Alt+Shift+r" }
    );
    api.menu.addItem(startRecorderMenuItem);
    if (api.core.window.loaded) {
      loadSidebar();
    } else {
      api.event.on("iina.window-loaded", loadSidebar);
    }
  }

  // packages/plugin/src/index.ts
  setupRecorder(iina);
})();
