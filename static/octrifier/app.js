// Fork of octrifier.varrock.sh, served as the /octrifier page of the SCHNODE
// dashboard. Upstream logic is unchanged; this adds the forum upload target
// (the octra.forum attachment ladder, see FORUM_* below) and moves the worker
// and module paths under /static/octrifier/.
import {
  charsets,
  getAutoAsciiCellSize,
  hexToRgb,
  processImageData,
  renderAsciiFromImageData,
  rgbToCss,
} from "./processor.mjs?v=20260605-1";

const palette = {
  blue: hexToRgb("#0000db"),
  white: hexToRgb("#ffffff"),
};

const gifWorkerScript = "/static/octrifier/gif.worker.js?v=1";
const gifBackgroundColor = { r: 255, g: 255, b: 255, a: 255 };

const state = {
  image: null,
  imageName: "",
  mediaType: "empty",
  asciiText: "",
  dragDepth: 0,
  finalCanvas: null,
  gifFrames: [],
  gifPreviewFrames: [],
  gifAsciiFrames: [],
  gifLoopCount: null,
  gifAnimationTimer: null,
  gifFrameIndex: 0,
  gifImageSettings: null,
  gifAsciiSettings: null,
  gifRenderJobId: 0,
  gifRenderPromise: null,
  gifExportBlob: null,
  gifExportJobId: 0,
  gifExportKind: null,
  gifExportPromise: null,
  forumPreview: null,
};

const elements = {
  imageInput: document.querySelector("#imageInput"),
  dropZone: document.querySelector("#dropZone"),
  previewStage: document.querySelector("#previewStage"),
  emptyState: document.querySelector("#emptyState"),
  canvasStack: document.querySelector("#canvasStack"),
  outputCanvas: document.querySelector("#outputCanvas"),
  asciiOutput: document.querySelector("#asciiOutput"),
  imageMeta: document.querySelector("#imageMeta"),
  renderMeta: document.querySelector("#renderMeta"),
  outputMode: document.querySelectorAll("input[name='outputMode']"),
  flipPalette: document.querySelector("#flipPalette"),
  processor: document.querySelector("#processor"),
  thresholdControl: document.querySelector("#thresholdControl"),
  threshold: document.querySelector("#threshold"),
  thresholdValue: document.querySelector("#thresholdValue"),
  ditherSpreadControl: document.querySelector("#ditherSpreadControl"),
  ditherSpread: document.querySelector("#ditherSpread"),
  ditherValue: document.querySelector("#ditherValue"),
  ditherStyleControl: document.querySelector("#ditherStyleControl"),
  ditherStyle: document.querySelector("#ditherStyle"),
  flashbang: document.querySelector("#flashbang"),
  flashbangValue: document.querySelector("#flashbangValue"),
  toneOptions: document.querySelector("#toneOptions"),
  asciiOptions: document.querySelector("#asciiOptions"),
  charset: document.querySelector("#charset"),
  autoCellSize: document.querySelector("#autoCellSize"),
  cellSize: document.querySelector("#cellSize"),
  cellSizeValue: document.querySelector("#cellSizeValue"),
  fontSize: document.querySelector("#fontSize"),
  fontSizeValue: document.querySelector("#fontSizeValue"),
  preparePfp: document.querySelector("#preparePfp"),
  downloadImage: document.querySelector("#downloadImage"),
  downloadText: document.querySelector("#downloadText"),
  pfpDialog: document.querySelector("#pfpDialog"),
  closePfpDialog: document.querySelector("#closePfpDialog"),
  cropCanvas: document.querySelector("#cropCanvas"),
  cropSize: document.querySelector("#cropSize"),
  cropSizeValue: document.querySelector("#cropSizeValue"),
  cancelPfp: document.querySelector("#cancelPfp"),
  applyPfp: document.querySelector("#applyPfp"),
  forumOptimize: document.querySelector("#forumOptimize"),
  forumInfo: document.querySelector("#forumInfo"),
  forumNote: document.querySelector("#forumNote"),
};

const offscreenCanvas = document.createElement("canvas");
const offscreenContext = offscreenCanvas.getContext("2d", { willReadFrequently: true });
const outputContext = elements.outputCanvas.getContext("2d");
const measureCanvas = document.createElement("canvas");
const measureContext = measureCanvas.getContext("2d");
const manualCellSizeMax = Number(elements.cellSize.max);
const monoFontFamily = '"SFMono-Regular", Consolas, "Liberation Mono", monospace';
const cropContext = elements.cropCanvas.getContext("2d");
const pfpOutputSize = 400;
const cropState = {
  dragging: false,
  dragOffsetX: 0,
  dragOffsetY: 0,
  scale: 1,
  size: 1,
  x: 0,
  y: 0,
};

function getSettings() {
  const fontSize = Number(elements.fontSize.value);
  const isFlipped = elements.flipPalette.checked;

  return {
    mode: document.querySelector("input[name='outputMode']:checked").value,
    blue: isFlipped ? palette.white : palette.blue,
    white: isFlipped ? palette.blue : palette.white,
    processor: elements.processor.value,
    threshold: Number(elements.threshold.value),
    ditherSpread: Number(elements.ditherSpread.value),
    ditherStyle: elements.ditherStyle.value,
    flashbang: Number(elements.flashbang.value),
    charset: charsets[elements.charset.value],
    cellSize: Number(elements.cellSize.value),
    characterAspect: getAsciiCharacterAspect(fontSize),
    fontSize,
  };
}

function applyAutoCellSize() {
  if (!hasLoadedMedia() || !elements.autoCellSize.checked) {
    return;
  }

  const { width, height } = getMediaSize();
  const nextCellSize = getAutoAsciiCellSize(
    width,
    height,
    getAsciiCharacterAspect(Number(elements.fontSize.value))
  );
  elements.cellSize.max = Math.max(manualCellSizeMax, nextCellSize);
  elements.cellSize.value = nextCellSize;
}

function getAsciiCharacterAspect(fontSize) {
  measureContext.font = `${fontSize}px ${monoFontFamily}`;
  const characterWidth = measureContext.measureText("M").width;

  if (!Number.isFinite(characterWidth) || characterWidth <= 0) {
    throw new Error("Unable to measure ASCII character width");
  }

  return characterWidth / fontSize;
}

function hasLoadedMedia() {
  return (
    (state.mediaType === "image" && Boolean(state.image)) ||
    (state.mediaType === "gif" && state.gifFrames.length > 0)
  );
}

function getMediaSize() {
  if (state.mediaType === "image" && state.image) {
    return {
      width: state.image.naturalWidth,
      height: state.image.naturalHeight,
    };
  }

  if (state.mediaType === "gif" && state.gifFrames.length > 0) {
    return {
      width: state.gifFrames[0].imageData.width,
      height: state.gifFrames[0].imageData.height,
    };
  }

  throw new Error("No media is loaded");
}

function getStaticImageData() {
  const { naturalWidth, naturalHeight } = state.image;
  offscreenCanvas.width = naturalWidth;
  offscreenCanvas.height = naturalHeight;
  offscreenContext.clearRect(0, 0, naturalWidth, naturalHeight);
  offscreenContext.drawImage(state.image, 0, 0, naturalWidth, naturalHeight);
  return offscreenContext.getImageData(0, 0, naturalWidth, naturalHeight);
}

function processSourceImageData(source, settings) {
  const processed = new ImageData(new Uint8ClampedArray(source.data), source.width, source.height);
  processImageData(processed, settings);
  return processed;
}

function processAsciiSourceImageData(source, settings) {
  return processSourceImageData(source, buildAsciiToneSettings(settings));
}

function buildAsciiToneSettings(settings) {
  return {
    ...settings,
    blue: palette.blue,
    white: palette.white,
  };
}

function renderAscii(settings, source) {
  const ascii = renderAsciiFromImageData(source, settings);
  drawAsciiFrame(ascii, settings);
  elements.renderMeta.textContent = buildAsciiMeta(ascii);
}

function render() {
  applyAutoCellSize();
  updateControls();
  updateButtons();

  const settings = getSettings();
  scheduleForumPreview(settings);

  if (!hasLoadedMedia()) {
    cancelGifRenderJob();
    stopGifAnimation();
    clearPreview();
    return;
  }

  if (state.mediaType === "gif") {
    renderGif(settings);
    return;
  }

  cancelGifRenderJob();
  stopGifAnimation();
  renderStaticImage(settings);
}

function renderStaticImage(settings) {
  const source = getStaticImageData();
  elements.previewStage.className = `preview-stage has-image mode-${settings.mode}`;
  elements.imageMeta.textContent = `${state.imageName} - ${state.image.naturalWidth} x ${state.image.naturalHeight}`;

  if (settings.mode === "ascii") {
    const processed = processAsciiSourceImageData(source, settings);
    renderAscii(settings, processed);
    state.finalCanvas = null;
  } else {
    const processed = processSourceImageData(source, settings);
    state.finalCanvas = imageDataToCanvas(processed);
    drawPreview();
    elements.renderMeta.textContent = buildRenderMeta(settings);
  }
}

function renderGif(settings) {
  elements.previewStage.className = `preview-stage has-image mode-${settings.mode}`;
  normalizeGifFrameIndex();
  elements.imageMeta.textContent = `${state.imageName} - ${state.gifFrames[0].imageData.width} x ${state.gifFrames[0].imageData.height} - ${state.gifFrames.length} frames`;

  if (settings.mode === "ascii") {
    renderGifAscii(settings);
    return;
  }

  renderGifImage(settings);
}

function renderGifAscii(settings) {
  const jobId = beginGifRenderJob();
  const asciiSettings = buildAsciiSettings(settings);
  state.gifAsciiSettings = asciiSettings;
  prepareGifAsciiFrames();

  const activeFrame = processGifAsciiFrame(state.gifFrameIndex, asciiSettings);
  if (!commitGifAsciiFrame(jobId, state.gifFrameIndex, activeFrame, settings)) {
    return;
  }

  ensureGifAnimation();

  const frameOrder = getGifFrameProcessingOrder(state.gifFrameIndex);
  state.gifRenderPromise =
    frameOrder.length === 0
      ? null
      : regenerateGifAsciiFrames(jobId, settings, asciiSettings, frameOrder);
}

function renderGifImage(settings) {
  const jobId = beginGifRenderJob();
  const imageSettings = buildImageSettings(settings);
  state.gifImageSettings = imageSettings;
  prepareGifPreviewFrames();

  const activeFrame = processGifFrame(state.gifFrameIndex, imageSettings);
  if (!commitGifFrame(jobId, state.gifFrameIndex, activeFrame)) {
    return;
  }

  elements.renderMeta.textContent = buildRenderMeta(settings);
  ensureGifAnimation();

  const frameOrder = getGifFrameProcessingOrder(state.gifFrameIndex);
  state.gifRenderPromise =
    frameOrder.length === 0 ? null : regenerateGifFrames(jobId, settings, imageSettings, frameOrder);
}

function normalizeGifFrameIndex() {
  if (state.gifFrames.length === 0) {
    state.gifFrameIndex = 0;
    return;
  }

  state.gifFrameIndex %= state.gifFrames.length;
}

function beginGifRenderJob() {
  state.gifRenderJobId += 1;
  invalidateGifExportCache();
  return state.gifRenderJobId;
}

function cancelGifRenderJob() {
  state.gifRenderJobId += 1;
  state.gifRenderPromise = null;
  invalidateGifExportCache();
}

function invalidateGifExportCache() {
  state.gifExportBlob = null;
  state.gifExportJobId = 0;
  state.gifExportKind = null;
  state.gifExportPromise = null;
}

function isGifRenderJobCurrent(jobId) {
  return state.mediaType === "gif" && state.gifRenderJobId === jobId;
}

function prepareGifPreviewFrames() {
  if (state.gifPreviewFrames.length !== state.gifFrames.length) {
    state.gifPreviewFrames = Array(state.gifFrames.length).fill(null);
  }
}

function prepareGifAsciiFrames() {
  if (state.gifAsciiFrames.length !== state.gifFrames.length) {
    state.gifAsciiFrames = Array(state.gifFrames.length).fill(null);
  }
}

function buildAsciiSettings(settings) {
  return {
    blue: settings.blue,
    white: settings.white,
    processor: settings.processor,
    threshold: settings.threshold,
    ditherSpread: settings.ditherSpread,
    ditherStyle: settings.ditherStyle,
    flashbang: settings.flashbang,
    charset: settings.charset,
    cellSize: settings.cellSize,
    characterAspect: settings.characterAspect,
    fontSize: settings.fontSize,
    key: JSON.stringify({
      blue: settings.blue,
      white: settings.white,
      processor: settings.processor,
      threshold: settings.threshold,
      ditherSpread: settings.ditherSpread,
      ditherStyle: settings.ditherStyle,
      flashbang: settings.flashbang,
      charset: settings.charset,
      cellSize: settings.cellSize,
      characterAspect: settings.characterAspect,
      fontSize: settings.fontSize,
    }),
  };
}

function buildImageSettings(settings) {
  return {
    blue: settings.blue,
    white: settings.white,
    processor: settings.processor,
    threshold: settings.threshold,
    ditherSpread: settings.ditherSpread,
    ditherStyle: settings.ditherStyle,
    flashbang: settings.flashbang,
    key: JSON.stringify({
      blue: settings.blue,
      white: settings.white,
      processor: settings.processor,
      threshold: settings.threshold,
      ditherSpread: settings.ditherSpread,
      ditherStyle: settings.ditherStyle,
      flashbang: settings.flashbang,
    }),
  };
}

function processGifFrame(frameIndex, imageSettings) {
  const processed = processSourceImageData(state.gifFrames[frameIndex].imageData, imageSettings);

  return {
    delay: state.gifFrames[frameIndex].delay,
    finalCanvas: imageDataToCanvas(processed),
    settingsKey: imageSettings.key,
    processed,
  };
}

function processGifAsciiFrame(frameIndex, asciiSettings) {
  const processed = processAsciiSourceImageData(state.gifFrames[frameIndex].imageData, asciiSettings);
  const ascii = renderAsciiFromImageData(processed, asciiSettings);

  return {
    ...ascii,
    delay: state.gifFrames[frameIndex].delay,
    settingsKey: asciiSettings.key,
  };
}

function commitGifFrame(jobId, frameIndex, frame) {
  if (!isGifRenderJobCurrent(jobId)) {
    return false;
  }

  state.gifPreviewFrames[frameIndex] = frame;

  if (frameIndex === state.gifFrameIndex) {
    state.finalCanvas = frame.finalCanvas;
    drawPreview();
  }

  return true;
}

function commitGifAsciiFrame(jobId, frameIndex, frame, settings) {
  if (!isGifRenderJobCurrent(jobId)) {
    return false;
  }

  state.gifAsciiFrames[frameIndex] = frame;

  if (frameIndex === state.gifFrameIndex) {
    drawAsciiFrame(frame, settings);
  }

  return true;
}

function getGifFrameProcessingOrder(startIndex) {
  const order = [];

  for (let offset = 1; offset < state.gifFrames.length; offset += 1) {
    order.push((startIndex + offset) % state.gifFrames.length);
  }

  return order;
}

async function regenerateGifFrames(jobId, settings, imageSettings, frameOrder) {
  let completedFrames = 1;

  for (const frameIndex of frameOrder) {
    await waitForNextAnimationFrame();

    if (!isGifRenderJobCurrent(jobId)) {
      return false;
    }

    const frame = processGifFrame(frameIndex, imageSettings);

    if (!commitGifFrame(jobId, frameIndex, frame)) {
      return false;
    }

    completedFrames += 1;
    elements.renderMeta.textContent = `${buildRenderMeta(settings)} - updating ${completedFrames}/${state.gifFrames.length}`;
  }

  if (isGifRenderJobCurrent(jobId)) {
    elements.renderMeta.textContent = buildRenderMeta(settings);
    state.gifRenderPromise = null;
  }

  return true;
}

async function regenerateGifAsciiFrames(jobId, settings, asciiSettings, frameOrder) {
  let completedFrames = 1;

  for (const frameIndex of frameOrder) {
    await waitForNextAnimationFrame();

    if (!isGifRenderJobCurrent(jobId)) {
      return false;
    }

    const frame = processGifAsciiFrame(frameIndex, asciiSettings);

    if (!commitGifAsciiFrame(jobId, frameIndex, frame, settings)) {
      return false;
    }

    completedFrames += 1;
    elements.renderMeta.textContent =
      `${buildGifAsciiMeta(state.gifAsciiFrames[state.gifFrameIndex], settings)} - updating ${completedFrames}/${state.gifFrames.length}`;
  }

  if (isGifRenderJobCurrent(jobId)) {
    elements.renderMeta.textContent = buildGifAsciiMeta(state.gifAsciiFrames[state.gifFrameIndex], settings);
    state.gifRenderPromise = null;
  }

  return true;
}

function waitForNextAnimationFrame() {
  return new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });
}

function clearPreview() {
  state.finalCanvas = null;
  state.gifPreviewFrames = [];
  state.gifAsciiFrames = [];
  state.gifImageSettings = null;
  state.gifAsciiSettings = null;
  elements.previewStage.className = "preview-stage";
  elements.imageMeta.textContent = "no image loaded";
  elements.renderMeta.textContent = "";
  if (elements.forumInfo) elements.forumInfo.textContent = "";
  outputContext.clearRect(0, 0, elements.outputCanvas.width, elements.outputCanvas.height);
}

function updateControls() {
  const isAscii = document.querySelector("input[name='outputMode']:checked").value === "ascii";
  elements.asciiOptions.hidden = !isAscii;
  // ascii output reads brightness per cell only: the tone processor, dither and
  // flashbang sliders have no effect there, so they collapse with their group
  elements.toneOptions.hidden = isAscii;
  elements.thresholdControl.hidden = elements.processor.value === "smooth";
  elements.ditherSpreadControl.hidden = elements.processor.value !== "dither";
  elements.ditherStyleControl.hidden = elements.processor.value !== "dither";
  // the forum note states the format this export will actually take
  if (elements.forumNote) {
    elements.forumNote.textContent = isTwoToneArtwork({ mode: isAscii ? "ascii" : "image", processor: elements.processor.value })
      ? "lossless png · up to 560 × 360 · ≤ 60 KB"
      : "webp/jpeg · max 1024 px · ≤ 60 KB";
  }
  elements.thresholdValue.textContent = elements.threshold.value;
  elements.ditherValue.textContent = elements.ditherSpread.value;
  elements.flashbangValue.textContent = Number(elements.flashbang.value).toFixed(2);
  elements.cellSize.disabled = elements.autoCellSize.checked;
  elements.cellSizeValue.textContent = elements.cellSize.value;
  elements.fontSizeValue.textContent = elements.fontSize.value;
}

function imageDataToCanvas(imageData) {
  const canvas = createCanvas(imageData.width, imageData.height);
  getCanvasContext(canvas).putImageData(imageData, 0, 0);
  return canvas;
}

function createCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function getCanvasContext(canvas) {
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("Canvas 2D context is unavailable");
  }

  return context;
}

function drawPreview() {
  const source = state.forumPreview ? state.forumPreview.canvas : state.finalCanvas;
  if (!source) {
    return;
  }

  resizeOutputCanvas(source);
  outputContext.clearRect(0, 0, elements.outputCanvas.width, elements.outputCanvas.height);
  outputContext.drawImage(source, 0, 0);
}

function ensureGifAnimation() {
  if (state.gifAnimationTimer !== null || state.mediaType !== "gif" || state.gifFrames.length <= 1) {
    return;
  }

  scheduleNextGifFrame();
}

function stopGifAnimation() {
  if (state.gifAnimationTimer === null) {
    return;
  }

  window.clearTimeout(state.gifAnimationTimer);
  state.gifAnimationTimer = null;
}

function scheduleNextGifFrame() {
  normalizeGifFrameIndex();
  const frame = state.gifFrames[state.gifFrameIndex];

  state.gifAnimationTimer = window.setTimeout(() => {
    if (state.mediaType !== "gif" || state.gifFrames.length === 0) {
      stopGifAnimation();
      return;
    }

    state.gifFrameIndex = (state.gifFrameIndex + 1) % state.gifFrames.length;
    drawCurrentGifFrame();
    scheduleNextGifFrame();
  }, frame.delay);
}

function drawCurrentGifFrame() {
  if (getOutputMode() === "ascii") {
    drawGifAsciiFrame();
    return;
  }

  drawGifPreviewFrame();
}

function drawGifPreviewFrame() {
  normalizeGifFrameIndex();
  const frame = getCurrentGifPreviewFrame();

  if (!frame) {
    return;
  }

  state.finalCanvas = frame.finalCanvas;
  drawPreview();
}

function drawGifAsciiFrame() {
  normalizeGifFrameIndex();
  const frame = getCurrentGifAsciiFrame();

  if (!frame) {
    return;
  }

  drawAsciiFrame(frame, getSettings());
}

function getCurrentGifPreviewFrame() {
  const frame = state.gifPreviewFrames[state.gifFrameIndex];

  if (!state.gifImageSettings || frame?.settingsKey === state.gifImageSettings.key) {
    return frame;
  }

  const currentFrame = processGifFrame(state.gifFrameIndex, state.gifImageSettings);
  state.gifPreviewFrames[state.gifFrameIndex] = currentFrame;
  invalidateGifExportCache();
  return currentFrame;
}

function getCurrentGifAsciiFrame() {
  const frame = state.gifAsciiFrames[state.gifFrameIndex];

  if (!state.gifAsciiSettings || frame?.settingsKey === state.gifAsciiSettings.key) {
    return frame;
  }

  const currentFrame = processGifAsciiFrame(state.gifFrameIndex, state.gifAsciiSettings);
  state.gifAsciiFrames[state.gifFrameIndex] = currentFrame;
  return currentFrame;
}

function drawAsciiFrame(frame, settings) {
  state.asciiText = frame.text;
  elements.asciiOutput.textContent = state.asciiText;
  elements.asciiOutput.style.color = rgbToCss(settings.blue);
  elements.asciiOutput.style.backgroundColor = rgbToCss(settings.white);
  elements.asciiOutput.style.fontSize = `${settings.fontSize}px`;
  elements.asciiOutput.style.lineHeight = `${settings.fontSize}px`;
  elements.renderMeta.textContent =
    state.mediaType === "gif" ? buildGifAsciiMeta(frame, settings) : buildAsciiMeta(frame);
}

function resizeOutputCanvas(source) {
  elements.outputCanvas.width = source.width;
  elements.outputCanvas.height = source.height;
}

function buildRenderMeta(settings) {
  const processorLabel =
    settings.processor === "dither" ? `${settings.processor} / ${settings.ditherStyle}` : settings.processor;
  const outputLabel =
    state.mediaType === "gif" ? `animated GIF (${state.gifFrames.length} frames)` : "PNG";

  return `${processorLabel} - ${state.finalCanvas.width} x ${state.finalCanvas.height} ${outputLabel}`;
}

function buildAsciiMeta(frame) {
  return `${frame.columns} x ${frame.rows} ASCII cells - ${Math.round(frame.cellWidth)} x ${Math.round(frame.cellHeight)} px samples`;
}

function buildGifAsciiMeta(frame, settings) {
  const processorLabel =
    settings.processor === "dither" ? `${settings.processor} / ${settings.ditherStyle}` : settings.processor;
  return `${buildAsciiMeta(frame)} - ${processorLabel} animated GIF (${state.gifFrames.length} frames)`;
}

function getOutputMode() {
  return document.querySelector("input[name='outputMode']:checked").value;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function updateButtons() {
  const hasMedia = hasLoadedMedia();
  const isAscii = document.querySelector("input[name='outputMode']:checked").value === "ascii";
  elements.preparePfp.disabled = state.mediaType !== "image" || !state.image;
  const forumOn = Boolean(elements.forumOptimize?.checked);
  elements.downloadImage.disabled = !hasMedia;
  elements.downloadImage.textContent = forumOn
    ? "download for octra.forum"
    : state.mediaType === "gif" ? (isAscii ? "download ascii gif" : "download gif") : "download png";
  elements.downloadText.disabled = !hasMedia || !isAscii;
}

// ---- octra.forum upload target ---------------------------------------------
// The forum compresses every attachment in the browser before it goes on chain:
// the longest side steps down 1024 -> 800 -> 640 -> 480 -> 360 -> 240 px, each
// size is tried as webp then jpeg, at quality 0.82 -> 0.70 -> 0.56 -> 0.42 ->
// 0.30, and the first result under the byte cap wins. The cap is the circle's
// max_media_kb (60 on octra.forum) measured on the base64 payload, so
// 60,000 * 3 / 4 - 16 = 44,984 raw bytes. Running the same ladder here means
// the forum stores the file untouched; the note under the checkbox says what
// the upload will weigh and how it lands in the 560 x 360 display box.
const FORUM_MAX_KB = 60;
const FORUM_MAX_RAW_BYTES = Math.floor((FORUM_MAX_KB * 1000 * 3) / 4) - 16;
const FORUM_SCALES = [1024, 800, 640, 480, 360, 240];
const FORUM_MIMES = ["image/webp", "image/jpeg"];
const FORUM_QUALITIES = [0.82, 0.7, 0.56, 0.42, 0.3];

// Dither and hard two-tone artwork is two colours per pixel, and the lossy half
// of the ladder is the worst thing that can happen to it: at quality 0.42 the
// webp encoder smears the pattern into blue-grey, and a smoothed downscale
// averages blue and white into a mid blue before the encoder even sees it.
// That art therefore takes a lossless png route down the same size ladder, and
// the scale-down re-renders the artwork from the original image at the target
// size so the dither is generated there instead of being resampled.
//
// The forum still re-encodes whatever it is given (webp first, 4:2:0 chroma),
// and a one-pixel dither is what that destroys first: a crisp 480 x 320 png
// comes back from its compressor with about half its pixels no longer pure
// blue or white. A 2 x 2 dither cell is exactly one chroma sample, so it
// survives: the same test comes back 77 % pure and small enough that the
// forum's ladder stays on webp 0.82 at full size instead of dropping quality
// or shrinking the image. Two-tone forum exports are therefore dithered at half
// resolution and doubled with nearest neighbour, and the size picked is the
// largest step where the forum's first encode (webp 0.82, no resize) fits the
// cap, so what it stores is that encode of this file and nothing smaller.
const FORUM_DITHER_BLOCK = 2;
// the cell each dither style is drawn with: only the 1 px styles need doubling,
// the coarse ones are already big enough to survive the forum's encoder
const DITHER_STYLE_CELL = {
  "ordered": 1,
  "diagonal-hatch": 1,
  "dot-matrix": 1,
  "newspaper-halftone": 1,
  "bayer-coarse": 2,
  "chunky-pixel": 6,
};
// posts show media contained in 560 x 360, so anything larger is resampled by
// the browser before anyone sees it, and that resample softens the 2 px cells
// again: the size chosen is the largest one that is shown 1:1
const FORUM_DISPLAY_WIDTH = 560;
const FORUM_DISPLAY_HEIGHT = 360;

function isTwoToneArtwork(settings) {
  return settings.mode !== "ascii" && (settings.processor === "dither" || settings.processor === "threshold");
}

function forumScaleCanvas(source, settings, maxDim, twoTone) {
  let width = source.width;
  let height = source.height;
  if (width > maxDim || height > maxDim) {
    const scale = maxDim / Math.max(width, height);
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
  }
  if (twoTone && state.mediaType === "image") {
    // resize the photo, then run the same processor: the dither pattern belongs
    // to the export size, not to the size it was previewed at. The dither is
    // generated at 1 / FORUM_DITHER_BLOCK of the size and doubled with nearest
    // neighbour so each dither cell is a block the forum's encoder keeps.
    // threshold art keeps its full resolution: its hard edges are flat colour
    // either side and survive the forum's encoder; it is the dither pattern that
    // has to be built out of cells big enough to survive it
    const cell = DITHER_STYLE_CELL[settings.ditherStyle] || 1;
    const block = settings.processor === "dither" ? Math.max(1, Math.ceil(FORUM_DITHER_BLOCK / cell)) : 1;
    const smallWidth = Math.max(1, Math.round(width / block));
    const smallHeight = Math.max(1, Math.round(height / block));
    offscreenCanvas.width = smallWidth;
    offscreenCanvas.height = smallHeight;
    offscreenContext.clearRect(0, 0, smallWidth, smallHeight);
    offscreenContext.imageSmoothingEnabled = true;
    offscreenContext.imageSmoothingQuality = "high";
    offscreenContext.drawImage(state.image, 0, 0, smallWidth, smallHeight);
    const processed = offscreenContext.getImageData(0, 0, smallWidth, smallHeight);
    processImageData(processed, settings);
    const small = imageDataToCanvas(processed);
    const canvas = createCanvas(smallWidth * block, smallHeight * block);
    const context = getCanvasContext(canvas);
    context.imageSmoothingEnabled = false;
    context.drawImage(small, 0, 0, canvas.width, canvas.height);
    return canvas;
  }
  const canvas = createCanvas(width, height);
  const context = getCanvasContext(canvas);
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  // a still frame of a gif cannot be re-dithered without re-running the frame
  // pipeline, so it is copied with nearest neighbour to keep it two-tone
  context.imageSmoothingEnabled = !twoTone;
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}
function forumSourceCanvas() {
  if (!hasLoadedMedia()) {
    return null;
  }
  const settings = getSettings();
  if (settings.mode === "ascii") {
    return state.asciiText ? renderAsciiTextToCanvas(state.asciiText, settings) : null;
  }
  return state.finalCanvas;
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
}

async function optimizeForForum() {
  const source = forumSourceCanvas();
  if (!source) {
    return null;
  }
  const settings = getSettings();
  const twoTone = isTwoToneArtwork(settings);
  // two-tone art: try a lossless png at every size before any lossy encode, so
  // a crisp png one step smaller always beats a webp that has smeared the pattern
  if (twoTone) {
    let keptLarger = null;
    let anyPng = null;
    for (const maxDim of FORUM_SCALES) {
      const canvas = forumScaleCanvas(source, settings, maxDim, true);
      const png = await canvasToBlob(canvas, "image/png");
      if (!png || png.type !== "image/png" || png.size > FORUM_MAX_RAW_BYTES) {
        continue;
      }
      const result = { blob: png, mime: "image/png", quality: null, width: canvas.width, height: canvas.height, maxDim };
      // the forum's ladder starts at webp 0.82 with the size unchanged: if that
      // fits, this png is uploaded at the size and quality it will be stored at
      const probe = await canvasToBlob(canvas, FORUM_MIMES[0], FORUM_QUALITIES[0]);
      const kept = probe && probe.type === FORUM_MIMES[0] && probe.size <= FORUM_MAX_RAW_BYTES;
      if (kept && canvas.width <= FORUM_DISPLAY_WIDTH && canvas.height <= FORUM_DISPLAY_HEIGHT) {
        return result;
      }
      if (kept && !keptLarger) {
        keptLarger = result;
      }
      if (!anyPng) {
        anyPng = result;
      }
    }
    if (keptLarger) return keptLarger;
    if (anyPng) return anyPng;
  }
  for (const maxDim of FORUM_SCALES) {
    const canvas = forumScaleCanvas(source, settings, maxDim, twoTone);
    const { width, height } = canvas;
    for (const mime of FORUM_MIMES) {
      for (const quality of FORUM_QUALITIES) {
        const blob = await canvasToBlob(canvas, mime, quality);
        if (!blob || blob.type !== mime) {
          continue;
        }
        if (blob.size <= FORUM_MAX_RAW_BYTES) {
          return { blob, mime, quality, width, height, maxDim };
        }
      }
    }
  }
  return null;
}

function forumBase64Bytes(size) {
  return Math.ceil(size / 3) * 4;
}

function forumSummary(result) {
  if (!result) {
    return "no octra.forum export at this state";
  }
  const kind = result.mime.replace("image/", "");
  const kb = (result.blob.size / 1000).toFixed(1);
  const payload = (forumBase64Bytes(result.blob.size) / 1000).toFixed(1);
  const frame = state.mediaType === "gif" ? " · still frame (gif sources upload as a still)" : "";
  const loss = result.quality == null ? "lossless" : `q ${result.quality}`;
  return `${result.width} x ${result.height} · ${kb} KB ${kind} (${loss}) · payload ${payload} of ${FORUM_MAX_KB} KB · shows at most 560 x 360${frame}`;
}

// With the forum option on, the preview shows the file that upload would be:
// the canvas the export builds (2 px dither cells, at the size the ladder
// picks; smooth art the webp it is encoded to), decoded back from the blob and
// drawn with pixelated scaling so the cells stay square on screen. The plain
// artwork draws first and the copy replaces it once the ladder has run, so
// dragging a slider never blanks the preview.
const FORUM_PREVIEW_DELAY = 180;
let forumPreviewTimer = null;
let forumPreviewJob = 0;
let forumPreviewCache = { key: "", canvas: null, result: null };

function forumOptimizeOn() {
  return Boolean(elements.forumOptimize && elements.forumOptimize.checked);
}

function forumPreviewKey(settings) {
  return JSON.stringify([
    state.mediaType,
    state.imageName,
    state.image ? state.image.naturalWidth : 0,
    state.image ? state.image.naturalHeight : 0,
    settings,
  ]);
}

function scheduleForumPreview(settings) {
  window.clearTimeout(forumPreviewTimer);
  forumPreviewTimer = null;
  forumPreviewJob += 1;
  state.forumPreview = null;
  elements.previewStage.classList.remove("forum-copy");
  elements.previewStage.classList.remove("forum-copy-exact");

  if (!forumOptimizeOn() || !hasLoadedMedia() || settings.mode === "ascii") {
    return;
  }

  const job = forumPreviewJob;
  forumPreviewTimer = window.setTimeout(() => {
    refreshForumPreview(job, settings);
  }, FORUM_PREVIEW_DELAY);
}

async function refreshForumPreview(job, settings) {
  const key = forumPreviewKey(settings);
  let entry = forumPreviewCache.key === key ? forumPreviewCache : null;

  if (!entry) {
    const result = await optimizeForForum();
    if (job !== forumPreviewJob || !result) {
      return;
    }
    const bitmap = await createImageBitmap(result.blob);
    const canvas = createCanvas(bitmap.width, bitmap.height);
    getCanvasContext(canvas).drawImage(bitmap, 0, 0);
    entry = { key, canvas, result };
    forumPreviewCache = entry;
  }

  if (job !== forumPreviewJob) {
    return;
  }

  state.forumPreview = entry;
  elements.previewStage.classList.add("forum-copy");
  // a two-tone copy is small enough to be shown at or above its own pixel size,
  // so whole-pixel scaling keeps the cells square
  if (entry.result.mime === "image/png") {
    elements.previewStage.classList.add("forum-copy-exact");
  }
  drawPreview();
  elements.renderMeta.textContent = buildForumCopyMeta(entry.result, settings);
}

function buildForumCopyMeta(copy, settings) {
  const processorLabel =
    settings.processor === "dither" ? `${settings.processor} / ${settings.ditherStyle}` : settings.processor;
  const kind = copy.mime.replace("image/", "");
  const loss = copy.quality == null ? "lossless" : `q ${copy.quality}`;
  const still = state.mediaType === "gif" ? " · still frame" : "";

  return `${processorLabel} - ${copy.width} x ${copy.height} ${kind} (${loss}) · octra.forum copy${still}`;
}

async function downloadForumImage() {
  if (!hasLoadedMedia()) {
    return;
  }
  const previousText = elements.downloadImage.textContent;
  elements.downloadImage.disabled = true;
  elements.downloadImage.textContent = "optimizing";
  try {
    const result = await optimizeForForum();
    if (!result) {
      elements.renderMeta.textContent = "octra.forum export failed at this size";
      return;
    }
    const extension = result.mime === "image/png" ? "png" : result.mime === "image/webp" ? "webp" : "jpg";
    const prefix = getOutputMode() === "ascii" ? "octrified-ascii" : "octrified";
    downloadBlob(result.blob, buildDownloadName(prefix, extension));
    if (elements.forumInfo) {
      elements.forumInfo.textContent = forumSummary(result);
    }
  } catch (error) {
    console.error(error);
    elements.renderMeta.textContent = "octra.forum export failed";
  } finally {
    elements.downloadImage.textContent = previousText;
    updateButtons();
  }
}

function loadFile(file) {
  if (!isAcceptedImageFile(file)) {
    elements.imageMeta.textContent = "drop an image file";
    return;
  }

  if (isGifFile(file)) {
    loadGifFile(file);
    return;
  }

  loadStaticImage(file);
}

function isAcceptedImageFile(file) {
  return file.type.startsWith("image/") || isGifFile(file);
}

function isGifFile(file) {
  return file.type === "image/gif" || /\.gif$/i.test(file.name);
}

function loadStaticImage(file) {
  const image = new Image();
  const objectUrl = URL.createObjectURL(file);

  image.addEventListener("load", () => {
    URL.revokeObjectURL(objectUrl);
    cancelGifRenderJob();
    stopGifAnimation();
    state.image = image;
    state.imageName = file.name;
    state.mediaType = "image";
    state.gifFrames = [];
    state.gifPreviewFrames = [];
    state.gifAsciiFrames = [];
    state.gifImageSettings = null;
    state.gifAsciiSettings = null;
    state.gifLoopCount = null;
    state.asciiText = "";
    render();
  });

  image.addEventListener("error", () => {
    URL.revokeObjectURL(objectUrl);
    showLoadError("Image could not be decoded by this browser");
  });

  image.src = objectUrl;
}

async function loadGifFile(file) {
  try {
    cancelGifRenderJob();
    stopGifAnimation();
    elements.imageMeta.textContent = "decoding gif...";
    const gif = decodeGif(await file.arrayBuffer());
    state.image = null;
    state.imageName = file.name;
    state.mediaType = "gif";
    state.gifFrames = gif.frames;
    state.gifPreviewFrames = [];
    state.gifAsciiFrames = [];
    state.gifImageSettings = null;
    state.gifAsciiSettings = null;
    state.gifLoopCount = gif.loopCount;
    state.gifFrameIndex = 0;
    state.asciiText = "";
    render();
  } catch (error) {
    console.error(error);
    showLoadError("GIF could not be decoded by this browser");
  }
}

function decodeGif(arrayBuffer) {
  const GifReaderCtor = window.GifReader;

  if (typeof GifReaderCtor !== "function") {
    throw new Error("GIF decoder is unavailable");
  }

  const bytes = new Uint8Array(arrayBuffer);
  const reader = new GifReaderCtor(bytes);
  const frameCount = reader.numFrames();
  const canvasPixels = new Uint8ClampedArray(reader.width * reader.height * 4);
  const frames = [];
  let previousFrame = null;
  let restorePixels = null;

  if (frameCount === 0) {
    throw new Error("GIF has no frames");
  }

  fillGifFrameRect(
    canvasPixels,
    { x: 0, y: 0, width: reader.width, height: reader.height },
    reader.width,
    gifBackgroundColor
  );

  for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
    if (previousFrame) {
      applyGifDisposal(canvasPixels, restorePixels, previousFrame, reader.width);
    }

    const frameInfo = reader.frameInfo(frameIndex);
    const restoreBeforeFrame =
      frameInfo.disposal === 3 ? new Uint8ClampedArray(canvasPixels) : null;
    reader.decodeAndBlitFrameRGBA(frameIndex, canvasPixels);
    frames.push({
      delay: frameInfo.delay * 10,
      imageData: new ImageData(new Uint8ClampedArray(canvasPixels), reader.width, reader.height),
    });
    previousFrame = frameInfo;
    restorePixels = restoreBeforeFrame;
  }

  return {
    frames,
    loopCount: reader.loopCount(),
  };
}

function applyGifDisposal(pixels, restorePixels, frameInfo, canvasWidth) {
  if (frameInfo.disposal === 2) {
    fillGifFrameRect(pixels, frameInfo, canvasWidth, gifBackgroundColor);
  } else if (frameInfo.disposal === 3 && restorePixels) {
    pixels.set(restorePixels);
  }
}

function fillGifFrameRect(pixels, frameInfo, canvasWidth, color) {
  for (let y = frameInfo.y; y < frameInfo.y + frameInfo.height; y += 1) {
    for (let x = frameInfo.x; x < frameInfo.x + frameInfo.width; x += 1) {
      const index = (y * canvasWidth + x) * 4;
      pixels[index] = color.r;
      pixels[index + 1] = color.g;
      pixels[index + 2] = color.b;
      pixels[index + 3] = color.a;
    }
  }
}

function clearMedia() {
  cancelGifRenderJob();
  stopGifAnimation();
  state.image = null;
  state.imageName = "";
  state.mediaType = "empty";
  state.asciiText = "";
  state.finalCanvas = null;
  state.gifFrames = [];
  state.gifPreviewFrames = [];
  state.gifAsciiFrames = [];
  state.gifImageSettings = null;
  state.gifAsciiSettings = null;
  state.gifLoopCount = null;
  state.gifFrameIndex = 0;
}

function showLoadError(message) {
  clearMedia();
  updateControls();
  updateButtons();
  clearPreview();
  elements.imageMeta.textContent = message;
}

function getDroppedImageFile(dataTransfer) {
  if (!dataTransfer) {
    return null;
  }

  const files = Array.from(dataTransfer.files);
  return files.find((file) => isAcceptedImageFile(file)) || null;
}

function getPastedImageFile(clipboardData) {
  if (!clipboardData) {
    return null;
  }

  for (const item of Array.from(clipboardData.items || [])) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) {
      continue;
    }

    const file = item.getAsFile();

    if (file && isAcceptedImageFile(file)) {
      return namedPastedFile(file);
    }
  }

  const [file] = Array.from(clipboardData.files || []).filter((candidate) => isAcceptedImageFile(candidate));
  return file ? namedPastedFile(file) : null;
}

// a screenshot on the clipboard has no filename; the export name is built from it
function namedPastedFile(file) {
  if (file.name) {
    return file;
  }

  const extension = file.type === "image/gif" ? "gif" : file.type === "image/webp" ? "webp" : file.type === "image/jpeg" ? "jpg" : "png";
  return new File([file], `pasted image.${extension}`, { type: file.type || "image/png" });
}

function setDragging(isDragging) {
  document.body.classList.toggle("is-dragging", isDragging);
  elements.dropZone.classList.toggle("dragging", isDragging);
}

function eventHasFiles(event) {
  return Array.from(event.dataTransfer?.types || []).includes("Files");
}

function preventFileNavigation(event) {
  if (!eventHasFiles(event)) {
    return false;
  }

  event.preventDefault();
  return true;
}

function openPfpDialog() {
  if (state.mediaType !== "image" || !state.image) {
    return;
  }

  const maxCropSize = Math.min(state.image.naturalWidth, state.image.naturalHeight);
  cropState.size = maxCropSize;
  cropState.x = (state.image.naturalWidth - maxCropSize) / 2;
  cropState.y = (state.image.naturalHeight - maxCropSize) / 2;
  elements.cropSize.max = maxCropSize;
  elements.cropSize.value = maxCropSize;
  elements.pfpDialog.showModal();
  resizeCropCanvas();
}

function closePfpDialog() {
  cropState.dragging = false;
  elements.cropCanvas.classList.remove("is-dragging");
  elements.pfpDialog.close();
}

function resizeCropCanvas() {
  if (!state.image || !elements.pfpDialog.open) {
    return;
  }

  const maxWidth = Math.max(240, Math.min(680, window.innerWidth - 56));
  const maxHeight = Math.max(240, Math.min(520, window.innerHeight - 260));
  cropState.scale = Math.min(
    maxWidth / state.image.naturalWidth,
    maxHeight / state.image.naturalHeight,
    1
  );
  elements.cropCanvas.width = Math.max(1, Math.round(state.image.naturalWidth * cropState.scale));
  elements.cropCanvas.height = Math.max(1, Math.round(state.image.naturalHeight * cropState.scale));
  drawCropCanvas();
}

function drawCropCanvas() {
  const { width, height } = elements.cropCanvas;
  const crop = getCropDisplayRect();

  cropContext.clearRect(0, 0, width, height);
  cropContext.drawImage(state.image, 0, 0, width, height);
  cropContext.fillStyle = "rgba(17, 19, 24, 0.55)";
  cropContext.fillRect(0, 0, width, height);
  cropContext.drawImage(
    state.image,
    cropState.x,
    cropState.y,
    cropState.size,
    cropState.size,
    crop.x,
    crop.y,
    crop.size,
    crop.size
  );
  cropContext.lineWidth = 2;
  cropContext.strokeStyle = "#c7f24f";
  cropContext.strokeRect(crop.x + 1, crop.y + 1, crop.size - 2, crop.size - 2);

  if (crop.size > 12) {
    cropContext.lineWidth = 1;
    cropContext.strokeStyle = "#0000db";
    cropContext.strokeRect(crop.x + 5, crop.y + 5, crop.size - 10, crop.size - 10);
  }

  elements.cropSizeValue.textContent = Math.round(cropState.size);
}

function getCropDisplayRect() {
  return {
    size: cropState.size * cropState.scale,
    x: cropState.x * cropState.scale,
    y: cropState.y * cropState.scale,
  };
}

function getCropSourcePoint(event) {
  const rect = elements.cropCanvas.getBoundingClientRect();
  const canvasX = (event.clientX - rect.left) * (elements.cropCanvas.width / rect.width);
  const canvasY = (event.clientY - rect.top) * (elements.cropCanvas.height / rect.height);

  return {
    x: canvasX / cropState.scale,
    y: canvasY / cropState.scale,
  };
}

function moveCropTo(x, y) {
  cropState.x = clamp(x, 0, state.image.naturalWidth - cropState.size);
  cropState.y = clamp(y, 0, state.image.naturalHeight - cropState.size);
  drawCropCanvas();
}

function startCropDrag(event) {
  if (!state.image) {
    return;
  }

  event.preventDefault();
  const point = getCropSourcePoint(event);
  const isInsideCrop =
    point.x >= cropState.x &&
    point.x <= cropState.x + cropState.size &&
    point.y >= cropState.y &&
    point.y <= cropState.y + cropState.size;

  if (!isInsideCrop) {
    moveCropTo(point.x - cropState.size / 2, point.y - cropState.size / 2);
  }

  cropState.dragging = true;
  cropState.dragOffsetX = point.x - cropState.x;
  cropState.dragOffsetY = point.y - cropState.y;
  elements.cropCanvas.classList.add("is-dragging");
  elements.cropCanvas.setPointerCapture(event.pointerId);
}

function dragCrop(event) {
  if (!cropState.dragging) {
    return;
  }

  event.preventDefault();
  const point = getCropSourcePoint(event);
  moveCropTo(point.x - cropState.dragOffsetX, point.y - cropState.dragOffsetY);
}

function stopCropDrag(event) {
  if (!cropState.dragging) {
    return;
  }

  cropState.dragging = false;
  elements.cropCanvas.classList.remove("is-dragging");

  if (elements.cropCanvas.hasPointerCapture(event.pointerId)) {
    elements.cropCanvas.releasePointerCapture(event.pointerId);
  }
}

function updateCropSize() {
  const nextSize = Number(elements.cropSize.value);
  const centerX = cropState.x + cropState.size / 2;
  const centerY = cropState.y + cropState.size / 2;
  cropState.size = nextSize;
  moveCropTo(centerX - nextSize / 2, centerY - nextSize / 2);
}

function applyPfpCrop() {
  if (state.mediaType !== "image" || !state.image) {
    return;
  }

  const pfpCanvas = document.createElement("canvas");
  const pfpContext = pfpCanvas.getContext("2d");
  pfpCanvas.width = pfpOutputSize;
  pfpCanvas.height = pfpOutputSize;
  pfpContext.imageSmoothingEnabled = true;
  pfpContext.imageSmoothingQuality = "high";
  pfpContext.drawImage(
    state.image,
    cropState.x,
    cropState.y,
    cropState.size,
    cropState.size,
    0,
    0,
    pfpOutputSize,
    pfpOutputSize
  );

  const image = new Image();

  image.addEventListener("load", () => {
    state.image = image;
    state.imageName = buildPfpName();
    state.mediaType = "image";
    state.gifFrames = [];
    state.gifPreviewFrames = [];
    state.gifAsciiFrames = [];
    state.gifImageSettings = null;
    state.gifAsciiSettings = null;
    state.gifLoopCount = null;
    state.asciiText = "";
    elements.processor.value = "dither";
    setOutputMode("image");
    closePfpDialog();
    render();
  });

  image.src = pfpCanvas.toDataURL("image/png");
}

function setOutputMode(mode) {
  elements.outputMode.forEach((control) => {
    control.checked = control.value === mode;
  });
}

function buildPfpName() {
  const base = state.imageName.replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]+/gi, "-").toLowerCase();
  return `${base || "image"}-twitter-pfp.png`;
}

async function downloadCanvas() {
  if (!hasLoadedMedia()) {
    return;
  }

  if (elements.forumOptimize?.checked) {
    await downloadForumImage();
    return;
  }

  if (getSettings().mode === "ascii") {
    if (state.mediaType === "gif") {
      await downloadAsciiGif();
      return;
    }

    downloadAsciiPng();
    return;
  }

  if (state.mediaType === "gif") {
    await downloadGif();
    return;
  }

  const fileName = buildDownloadName("octrified", "png");
  const file = canvasToPngFile(state.finalCanvas, fileName);

  if (canShareFile(file)) {
    navigator.share({
      files: [file],
      title: "Octrified image",
    }).catch((error) => {
      if (error.name !== "AbortError") {
        elements.renderMeta.textContent = "Image share failed";
      }
    });
    return;
  }

  downloadBlob(file, fileName);
}

async function downloadGif() {
  if (state.gifPreviewFrames.length === 0) {
    return;
  }

  const previousText = elements.downloadImage.textContent;
  elements.downloadImage.disabled = true;
  elements.downloadImage.textContent = "preparing gif";

  try {
    const fileName = buildDownloadName("octrified", "gif");
    const blob = await getGifExportBlob();
    const file = new File([blob], fileName, { type: "image/gif" });

    if (canShareFile(file)) {
      await navigator.share({
        files: [file],
        title: "Octrified GIF",
      });
      return;
    }

    downloadBlob(blob, fileName);
  } catch (error) {
    if (error.name !== "AbortError") {
      console.error(error);
      elements.renderMeta.textContent = "GIF export failed";
    }
  } finally {
    elements.downloadImage.textContent = previousText;
    updateButtons();
  }
}

async function downloadAsciiGif() {
  if (state.gifAsciiFrames.length === 0) {
    return;
  }

  const previousText = elements.downloadImage.textContent;
  elements.downloadImage.disabled = true;
  elements.downloadImage.textContent = "preparing ascii gif";

  try {
    const fileName = buildDownloadName("octrified-ascii", "gif");
    const blob = await getGifAsciiExportBlob();
    const file = new File([blob], fileName, { type: "image/gif" });

    if (canShareFile(file)) {
      await navigator.share({
        files: [file],
        title: "Octrified ASCII GIF",
      });
      return;
    }

    downloadBlob(blob, fileName);
  } catch (error) {
    if (error.name !== "AbortError") {
      console.error(error);
      elements.renderMeta.textContent = "ASCII GIF export failed";
    }
  } finally {
    elements.downloadImage.textContent = previousText;
    updateButtons();
  }
}

async function getGifExportBlob() {
  await waitForCurrentGifRender();

  return getCachedGifExportBlob(
    "image",
    () => state.gifPreviewFrames.slice(),
    () => buildRenderMeta(getSettings())
  );
}

async function getGifAsciiExportBlob() {
  await waitForCurrentGifAsciiRender();

  const settings = getSettings();
  return getCachedGifExportBlob(
    "ascii",
    () => state.gifAsciiFrames.map((frame) => ({
      delay: frame.delay,
      finalCanvas: renderAsciiTextToCanvas(frame.text, settings),
    })),
    () => buildGifAsciiMeta(state.gifAsciiFrames[state.gifFrameIndex], settings)
  );
}

function getCachedGifExportBlob(exportKind, getFrames, getMeta) {
  const exportJobId = state.gifRenderJobId;

  if (
    state.gifExportBlob &&
    state.gifExportJobId === exportJobId &&
    state.gifExportKind === exportKind
  ) {
    return state.gifExportBlob;
  }

  if (
    state.gifExportPromise &&
    state.gifExportJobId === exportJobId &&
    state.gifExportKind === exportKind
  ) {
    return state.gifExportPromise;
  }

  const frames = getFrames();
  const exportPromise = encodeGif(frames).then((blob) => {
    if (
      state.gifRenderJobId === exportJobId &&
      state.gifExportKind === exportKind &&
      state.gifExportPromise === exportPromise
    ) {
      state.gifExportBlob = blob;
      state.gifExportPromise = null;
      elements.renderMeta.textContent = getMeta();
    }

    return blob;
  }).catch((error) => {
    if (state.gifExportPromise === exportPromise) {
      state.gifExportPromise = null;
    }

    throw error;
  });

  state.gifExportJobId = exportJobId;
  state.gifExportKind = exportKind;
  state.gifExportPromise = exportPromise;
  return exportPromise;
}

async function waitForCurrentGifRender() {
  while (state.gifRenderPromise) {
    const activePromise = state.gifRenderPromise;
    await activePromise;

    if (state.gifRenderPromise === activePromise) {
      state.gifRenderPromise = null;
    }
  }

  if (!areGifPreviewFramesCurrent()) {
    const settings = getSettings();
    renderGifImage(settings);
    await waitForCurrentGifRender();
  }
}

async function waitForCurrentGifAsciiRender() {
  while (state.gifRenderPromise) {
    const activePromise = state.gifRenderPromise;
    await activePromise;

    if (state.gifRenderPromise === activePromise) {
      state.gifRenderPromise = null;
    }
  }

  if (!areGifAsciiFramesCurrent()) {
    const settings = getSettings();
    renderGifAscii(settings);
    await waitForCurrentGifAsciiRender();
  }
}

function areGifPreviewFramesCurrent() {
  if (!state.gifImageSettings || state.gifPreviewFrames.length !== state.gifFrames.length) {
    return false;
  }

  return state.gifPreviewFrames.every(
    (frame) => frame?.settingsKey === state.gifImageSettings.key
  );
}

function areGifAsciiFramesCurrent() {
  if (!state.gifAsciiSettings || state.gifAsciiFrames.length !== state.gifFrames.length) {
    return false;
  }

  return state.gifAsciiFrames.every(
    (frame) => frame?.settingsKey === state.gifAsciiSettings.key
  );
}

function encodeGif(frames) {
  return new Promise((resolve, reject) => {
    const GifEncoder = window.GIF;

    if (typeof GifEncoder !== "function") {
      reject(new Error("GIF encoder is unavailable"));
      return;
    }

    const encoder = new GifEncoder({
      height: frames[0].finalCanvas.height,
      quality: 1,
      workerScript: gifWorkerScript,
      workers: Math.min(2, frames.length),
      width: frames[0].finalCanvas.width,
    });

    encoder.on("finished", resolve);
    encoder.on("progress", (progress) => {
      elements.renderMeta.textContent = `Rendering GIF ${Math.round(progress * 100)}%`;
    });
    encoder.on("abort", () => {
      reject(new Error("GIF render aborted"));
    });

    frames.forEach((frame) => {
      encoder.addFrame(frame.finalCanvas, {
        copy: true,
        delay: frame.delay,
      });
    });

    try {
      encoder.render();
    } catch (error) {
      reject(error);
    }
  });
}

function canvasToPngFile(canvas, fileName) {
  const dataUrl = canvas.toDataURL("image/png");
  const blob = dataUrlToBlob(dataUrl);
  return new File([blob], fileName, { type: "image/png" });
}

function dataUrlToBlob(dataUrl) {
  const [metadata, data] = dataUrl.split(",");
  const mimeMatch = metadata.match(/^data:(.+);base64$/);

  if (!mimeMatch) {
    throw new Error("Expected a base64 data URL");
  }

  const bytes = atob(data);
  const buffer = new Uint8Array(bytes.length);

  for (let index = 0; index < bytes.length; index += 1) {
    buffer[index] = bytes.charCodeAt(index);
  }

  return new Blob([buffer], { type: mimeMatch[1] });
}

function canShareFile(file) {
  return Boolean(isIosBrowser() && navigator.canShare?.({ files: [file] }) && navigator.share);
}

function isIosBrowser() {
  return (
    /iPad|iPhone|iPod/.test(navigator.platform) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function downloadBlob(blob, fileName) {
  const link = document.createElement("a");
  link.download = fileName;
  link.href = URL.createObjectURL(blob);
  link.click();
  URL.revokeObjectURL(link.href);
}

function downloadAsciiText() {
  if (!state.asciiText) {
    return;
  }

  const blob = new Blob([state.asciiText], { type: "text/plain;charset=utf-8" });
  const link = document.createElement("a");
  link.download = buildDownloadName("octrified-ascii", "txt");
  link.href = URL.createObjectURL(blob);
  link.click();
  URL.revokeObjectURL(link.href);
}

function downloadAsciiPng() {
  const settings = getSettings();
  const exportCanvas = renderAsciiTextToCanvas(state.asciiText, settings);

  const link = document.createElement("a");
  link.download = buildDownloadName("octrified-ascii", "png");
  link.href = exportCanvas.toDataURL("image/png");
  link.click();
}

function renderAsciiTextToCanvas(text, settings) {
  const lines = text.split("\n");
  const exportCanvas = createCanvas(1, 1);
  const exportContext = getCanvasContext(exportCanvas);
  const padding = settings.fontSize * 2;
  const lineHeight = settings.fontSize;
  const charWidth = settings.fontSize * settings.characterAspect;
  exportCanvas.width = Math.ceil(lines[0].length * charWidth + padding * 2);
  exportCanvas.height = Math.ceil(lines.length * lineHeight + padding * 2);

  exportContext.fillStyle = rgbToCss(settings.white);
  exportContext.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
  exportContext.fillStyle = rgbToCss(settings.blue);
  exportContext.font = `${settings.fontSize}px ${monoFontFamily}`;
  exportContext.textBaseline = "top";

  lines.forEach((line, index) => {
    exportContext.fillText(line, padding, padding + index * lineHeight);
  });

  return exportCanvas;
}

function handlePreviewContextMenu(event) {
  if (state.mediaType !== "gif") {
    return;
  }

  if (getSettings().mode === "ascii") {
    if (state.gifAsciiFrames.length === 0) {
      return;
    }

    event.preventDefault();
    downloadAsciiGif();
    return;
  }

  if (state.gifPreviewFrames.length > 0) {
    event.preventDefault();
    downloadGif();
  }
}

function buildDownloadName(prefix, extension) {
  const base = state.imageName.replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]+/gi, "-").toLowerCase();
  return `${prefix}-${base || "image"}.${extension}`;
}

function bindEvents() {
  elements.imageInput.addEventListener("change", (event) => {
    const [file] = event.target.files;

    if (file) {
      loadFile(file);
    }
  });

  document.addEventListener("dragenter", (event) => {
    if (!preventFileNavigation(event)) {
      return;
    }

    state.dragDepth += 1;
    setDragging(true);
  });

  document.addEventListener("dragover", (event) => {
    if (preventFileNavigation(event) && event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
  });

  document.addEventListener("dragleave", (event) => {
    if (!eventHasFiles(event)) {
      return;
    }

    state.dragDepth = Math.max(0, state.dragDepth - 1);

    if (state.dragDepth === 0) {
      setDragging(false);
    }
  });

  document.addEventListener("drop", (event) => {
    if (!preventFileNavigation(event)) {
      return;
    }

    state.dragDepth = 0;
    setDragging(false);

    const file = getDroppedImageFile(event.dataTransfer);

    if (file) {
      loadFile(file);
    } else {
      elements.imageMeta.textContent = "drop an image file";
    }
  });

  document.addEventListener("paste", (event) => {
    // the crop dialog owns the image while it is open; everything else on the
    // page is a control, so a pasted image is always meant for the preview
    if (elements.pfpDialog?.open) {
      return;
    }

    const file = getPastedImageFile(event.clipboardData);

    if (!file) {
      return;
    }

    event.preventDefault();
    loadFile(file);
  });

  [
    ...elements.outputMode,
    elements.flipPalette,
    elements.processor,
    elements.threshold,
    elements.ditherSpread,
    elements.ditherStyle,
    elements.flashbang,
    elements.charset,
    elements.autoCellSize,
    elements.cellSize,
    elements.fontSize,
  ].forEach((control) => {
    control.addEventListener("input", render);
    control.addEventListener("change", render);
  });

  elements.forumOptimize?.addEventListener("change", updateButtons);
  elements.forumOptimize?.addEventListener("change", render);
  elements.downloadImage.addEventListener("click", downloadCanvas);
  elements.downloadText.addEventListener("click", downloadAsciiText);
  elements.preparePfp.addEventListener("click", openPfpDialog);
  elements.closePfpDialog.addEventListener("click", closePfpDialog);
  elements.cancelPfp.addEventListener("click", closePfpDialog);
  elements.applyPfp.addEventListener("click", applyPfpCrop);
  elements.cropSize.addEventListener("input", updateCropSize);
  elements.cropCanvas.addEventListener("pointerdown", startCropDrag);
  elements.cropCanvas.addEventListener("pointermove", dragCrop);
  elements.cropCanvas.addEventListener("pointerup", stopCropDrag);
  elements.cropCanvas.addEventListener("pointercancel", stopCropDrag);
  elements.outputCanvas.addEventListener("contextmenu", handlePreviewContextMenu);
  elements.asciiOutput.addEventListener("contextmenu", handlePreviewContextMenu);
  window.addEventListener("resize", resizeCropCanvas);
}

bindEvents();
render();
