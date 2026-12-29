// Fork of octrifier.varrock.sh, served as the /octrifier page of the SCHNODE
// dashboard. Upstream logic is unchanged except that the artwork is rendered at
// most ARTWORK_MAX_SIDE px on its longest side (see limitArtworkSize), so the
// canvas the preview shows is the file the download button saves, and the
// worker and module paths move under /static/octrifier/.
import {
  charsets,
  getAutoAsciiCellSize,
  hexToRgb,
  processImageData,
  renderAsciiFromImageData,
  rgbToCss,
} from "./processor.mjs?v=20261229-1";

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
  gifBaseFrames: [],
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
  forumCopy: null,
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
  imageScale: document.querySelector("#imageScale"),
  processor: document.querySelector("#processor"),
  thresholdControl: document.querySelector("#thresholdControl"),
  threshold: document.querySelector("#threshold"),
  thresholdValue: document.querySelector("#thresholdValue"),
  ditherSpreadControl: document.querySelector("#ditherSpreadControl"),
  ditherSpread: document.querySelector("#ditherSpread"),
  ditherScaleControl: document.querySelector("#ditherScaleControl"),
  ditherScale: document.querySelector("#ditherScale"),
  ditherScaleValue: document.querySelector("#ditherScaleValue"),
  ditherValue: document.querySelector("#ditherValue"),
  ditherStyleControl: document.querySelector("#ditherStyleControl"),
  ditherStyle: document.querySelector("#ditherStyle"),
  blueFade: document.querySelector("#blueFade"),
  blueFadeValue: document.querySelector("#blueFadeValue"),
  toneOptions: document.querySelector("#toneOptions"),
  asciiOptions: document.querySelector("#asciiOptions"),
  charset: document.querySelector("#charset"),
  autoCellSize: document.querySelector("#autoCellSize"),
  cellSize: document.querySelector("#cellSize"),
  cellSizeValue: document.querySelector("#cellSizeValue"),
  fontSize: document.querySelector("#fontSize"),
  fontSizeValue: document.querySelector("#fontSizeValue"),
  openCrop: document.querySelector("#openCrop"),
  downloadImage: document.querySelector("#downloadImage"),
  downloadText: document.querySelector("#downloadText"),
  resetControls: document.querySelector("#resetControls"),
  controlPanel: document.querySelector(".control-panel"),
  buttonRow: document.querySelector("#buttonRow"),
  forumCheck: document.querySelector("#forumCheck"),
  forumInfo: document.querySelector("#forumInfo"),
  cropDialog: document.querySelector("#cropDialog"),
  closeCropDialog: document.querySelector("#closeCropDialog"),
  cropCanvas: document.querySelector("#cropCanvas"),
  cropSize: document.querySelector("#cropSize"),
  cropSizeValue: document.querySelector("#cropSizeValue"),
  cancelCrop: document.querySelector("#cancelCrop"),
  applyCrop: document.querySelector("#applyCrop"),
  cropScale: document.querySelector("#cropScale"),
};

const offscreenCanvas = document.createElement("canvas");
const offscreenContext = offscreenCanvas.getContext("2d", { willReadFrequently: true });
const outputContext = elements.outputCanvas.getContext("2d");
const measureCanvas = document.createElement("canvas");
const measureContext = measureCanvas.getContext("2d");
const manualCellSizeMax = Number(elements.cellSize.max);
// Downloads stop here on the longest side. The artwork is rendered at this size
// in the first place, so the canvas the preview draws is the file the download
// button saves: no separate export path, no resampling on the way out.
const ARTWORK_MAX_SIDE = 1024;
const monoFontFamily = '"SFMono-Regular", Consolas, "Liberation Mono", monospace';
const cropContext = elements.cropCanvas.getContext("2d");
const cropDefaultSize = 400;

// the crop dialog exports a square whose side is the export size picked there
// (400 px, the twitter avatar size, unless another size is chosen)
function getCropOutputSize() {
  const size = Number(elements.cropScale ? elements.cropScale.value : 0);
  return Number.isFinite(size) && size > 0 ? size : cropDefaultSize;
}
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
    ditherScale: Number(elements.ditherScale.value),
    blueFade: Number(elements.blueFade.value),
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

// the size control picks the artwork's longest side out of the steps
// octra.forum's uploader uses, so a size chosen here is one the forum keeps
// rather than one it shrinks down to (1024 px, the cap, when it is left at full)
function getArtworkMaxSide() {
  const side = Number(elements.imageScale ? elements.imageScale.value : 0);
  return Number.isFinite(side) && side > 0 ? side : ARTWORK_MAX_SIDE;
}

function limitArtworkSize(width, height, maxSide = getArtworkMaxSide()) {
  const longest = Math.max(width, height);

  if (longest <= maxSide) {
    return { width, height };
  }

  const scale = maxSide / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function getStaticImageData() {
  const { naturalWidth, naturalHeight } = state.image;
  const { width, height } = limitArtworkSize(naturalWidth, naturalHeight);
  offscreenCanvas.width = width;
  offscreenCanvas.height = height;
  offscreenContext.clearRect(0, 0, width, height);
  offscreenContext.imageSmoothingEnabled = width !== naturalWidth || height !== naturalHeight;
  offscreenContext.imageSmoothingQuality = "high";
  offscreenContext.drawImage(state.image, 0, 0, width, height);
  return offscreenContext.getImageData(0, 0, width, height);
}

function processSourceImageData(source, settings) {
  if (settings.processor === "dither" && settings.ditherScale > 1) {
    return processBlockDither(source, settings);
  }

  const processed = new ImageData(new Uint8ClampedArray(source.data), source.width, source.height);
  processImageData(processed, settings);
  return processed;
}

// dither cell: average each scale x scale block of the source into one tone,
// dither that smaller grid, then fill every block flat with the dithered
// result. one decision per block is what keeps the pattern coarse and the png
// small (the alpha of every pixel is kept as it was in the source).
function processBlockDither(source, settings) {
  const scale = settings.ditherScale;
  const gridWidth = Math.max(1, Math.ceil(source.width / scale));
  const gridHeight = Math.max(1, Math.ceil(source.height / scale));
  const grid = new ImageData(gridWidth, gridHeight);

  for (let y = 0; y < gridHeight; y += 1) {
    for (let x = 0; x < gridWidth; x += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let count = 0;

      for (let dy = 0; dy < scale; dy += 1) {
        const sourceY = y * scale + dy;

        if (sourceY >= source.height) {
          break;
        }

        for (let dx = 0; dx < scale; dx += 1) {
          const sourceX = x * scale + dx;

          if (sourceX >= source.width) {
            continue;
          }

          const index = (sourceY * source.width + sourceX) * 4;
          red += source.data[index];
          green += source.data[index + 1];
          blue += source.data[index + 2];
          count += 1;
        }
      }

      const index = (y * gridWidth + x) * 4;
      grid.data[index] = Math.round(red / count);
      grid.data[index + 1] = Math.round(green / count);
      grid.data[index + 2] = Math.round(blue / count);
      grid.data[index + 3] = 255;
    }
  }

  processImageData(grid, settings);

  const processed = new ImageData(source.width, source.height);

  for (let y = 0; y < gridHeight; y += 1) {
    for (let x = 0; x < gridWidth; x += 1) {
      const index = (y * gridWidth + x) * 4;
      const red = grid.data[index];
      const green = grid.data[index + 1];
      const blue = grid.data[index + 2];

      for (let dy = 0; dy < scale; dy += 1) {
        const pixelY = y * scale + dy;

        if (pixelY >= source.height) {
          break;
        }

        for (let dx = 0; dx < scale; dx += 1) {
          const pixelX = x * scale + dx;

          if (pixelX >= source.width) {
            continue;
          }

          const out = (pixelY * source.width + pixelX) * 4;
          processed.data[out] = red;
          processed.data[out + 1] = green;
          processed.data[out + 2] = blue;
          processed.data[out + 3] = source.data[out + 3];
        }
      }
    }
  }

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
  scheduleForumCheck(settings);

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

function previewStageClass(settings) {
  // two-tone art is drawn with nearest-neighbour scaling (octrifier.css)
  const tone = settings.mode === "image" && settings.processor !== "smooth" ? " two-tone" : "";
  return `preview-stage has-image mode-${settings.mode}${tone}`;
}

function renderStaticImage(settings) {
  const source = getStaticImageData();
  elements.previewStage.className = previewStageClass(settings);
  const artworkSize = limitArtworkSize(state.image.naturalWidth, state.image.naturalHeight);
  const loadedSize = `${state.image.naturalWidth} × ${state.image.naturalHeight}`;
  elements.imageMeta.textContent =
    artworkSize.width === state.image.naturalWidth && artworkSize.height === state.image.naturalHeight
      ? `${state.imageName} - ${loadedSize}`
      : `${state.imageName} · ${artworkSize.width} × ${artworkSize.height} (from ${loadedSize})`;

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
  elements.previewStage.className = previewStageClass(settings);
  normalizeGifFrameIndex();
  elements.imageMeta.textContent = `${state.imageName} · ${state.gifFrames[0].imageData.width} × ${state.gifFrames[0].imageData.height} · ${state.gifFrames.length} frames`;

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
    blueFade: settings.blueFade,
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
      blueFade: settings.blueFade,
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
    ditherScale: settings.ditherScale,
    blueFade: settings.blueFade,
    key: JSON.stringify({
      blue: settings.blue,
      white: settings.white,
      processor: settings.processor,
      threshold: settings.threshold,
      ditherSpread: settings.ditherSpread,
      ditherStyle: settings.ditherStyle,
      ditherScale: settings.ditherScale,
      blueFade: settings.blueFade,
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
  outputContext.clearRect(0, 0, elements.outputCanvas.width, elements.outputCanvas.height);
}

function updateControls() {
  const isAscii = document.querySelector("input[name='outputMode']:checked").value === "ascii";
  elements.asciiOptions.hidden = !isAscii;
  // ascii output reads brightness per cell only: the tone processor, dither and
  // blue fade sliders have no effect there, so they collapse with their group
  elements.toneOptions.hidden = isAscii;
  elements.thresholdControl.hidden = elements.processor.value === "smooth";
  elements.ditherSpreadControl.hidden = elements.processor.value !== "dither";
  elements.ditherStyleControl.hidden = elements.processor.value !== "dither";
  elements.ditherScaleControl.hidden = elements.processor.value !== "dither";
  elements.ditherScaleValue.textContent = `${elements.ditherScale.value} px`;
  elements.thresholdValue.textContent = `${elements.threshold.value}/${elements.threshold.max}`;
  elements.ditherValue.textContent = `${elements.ditherSpread.value}/${elements.ditherSpread.max}`;
  elements.blueFadeValue.textContent = `${Number(elements.blueFade.value).toFixed(2)}/${Number(elements.blueFade.max).toFixed(2)}`;
  elements.cellSize.disabled = elements.autoCellSize.checked;
  elements.cellSizeValue.textContent = elements.cellSize.value;
  elements.fontSizeValue.textContent = elements.fontSize.value;
  elements.resetControls.disabled = atControlDefaults();
  elements.forumCheck.disabled = isAscii || !hasLoadedMedia();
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
  const artwork = state.forumCopy ? state.forumCopy.canvas : state.finalCanvas;

  if (!artwork) {
    return;
  }

  resizeOutputCanvas(artwork);
  outputContext.clearRect(0, 0, elements.outputCanvas.width, elements.outputCanvas.height);
  outputContext.drawImage(artwork, 0, 0);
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
  const ditherScaleLabel = settings.ditherScale > 1 ? ` (${settings.ditherScale} px cells)` : "";
  const processorLabel =
    settings.processor === "dither"
      ? `${settings.processor} / ${settings.ditherStyle}${ditherScaleLabel}`
      : settings.processor;
  const outputLabel =
    state.mediaType === "gif" ? `animated GIF (${state.gifFrames.length} frames)` : "PNG";

  return `${processorLabel} · ${state.finalCanvas.width} × ${state.finalCanvas.height} ${outputLabel}`;
}

function buildAsciiMeta(frame) {
  return `${frame.columns} × ${frame.rows} ASCII cells · ${Math.round(frame.cellWidth)} × ${Math.round(frame.cellHeight)} px samples`;
}

function buildGifAsciiMeta(frame, settings) {
  const processorLabel =
    settings.processor === "dither" ? `${settings.processor} / ${settings.ditherStyle}` : settings.processor;
  return `${buildAsciiMeta(frame)} - ${processorLabel} animated GIF (${state.gifFrames.length} frames)`;
}

// octra.forum re-encodes every image in the browser before it is uploaded (its
// uploader was read for this): the longest side steps 1024 -> 800 -> 640 -> 480
// -> 360 -> 240 px, each size is tried as webp then jpeg at quality 0.82 ->
// 0.70 -> 0.56 -> 0.42 -> 0.30, and the first result that fits the payload cap
// wins. The cap comes from the circle's max_media_kb (60 on octra.forum, held
// between 8 and 60) measured on the base64 payload, capped at 44,000 raw bytes.
// The forum check below runs that same ladder on the artwork here and paints
// the file the forum would store, decoded, so the damage is visible before
// uploading. It only reads: the download stays a lossless png at up to 1024 px.
const FORUM_MAX_KB = 60;
const FORUM_MAX_RAW_BYTES = Math.max(
  4000,
  Math.min(44000, Math.floor((FORUM_MAX_KB * 1000 * 3) / 4) - 16),
);
const FORUM_SCALES = [1024, 800, 640, 480, 360, 240];
const FORUM_MIMES = ["image/webp", "image/jpeg"];
const FORUM_QUALITIES = [0.82, 0.7, 0.56, 0.42, 0.3];
const FORUM_CHECK_DELAY = 180;
let forumCheckTimer = null;
let forumCheckJob = 0;
let forumCheckCache = { key: "", entry: null };

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => {
    canvas.toBlob(resolve, mime, quality);
  });
}

function forumCheckOn() {
  return Boolean(elements.forumCheck && elements.forumCheck.checked);
}

function forumCheckIdleNote() {
  if (getOutputMode() === "ascii") {
    return "artwork only";
  }

  if (!hasLoadedMedia()) {
    return "load an image to check it";
  }

  return "read-only · the download stays lossless png";
}

function forumCheckKey(settings) {
  const image = state.image;
  return JSON.stringify([
    state.mediaType,
    state.imageName,
    image ? image.naturalWidth : 0,
    image ? image.naturalHeight : 0,
    settings,
  ]);
}

function setForumNote(text, isResult) {
  if (!elements.forumInfo) {
    return;
  }

  elements.forumInfo.textContent = text;
  elements.forumInfo.classList.toggle("out", Boolean(isResult));
}

function forumKind(mime) {
  return mime.replace("image/", "");
}

function forumPayloadBytes(size) {
  return Math.ceil(size / 3) * 4;
}

function forumCopySummary(copy) {
  const kb = (copy.blob.size / 1000).toFixed(1);
  const payload = (forumPayloadBytes(copy.blob.size) / 1000).toFixed(1);
  return `${forumKind(copy.mime)} q ${copy.quality} · ${copy.width} × ${copy.height} · ${kb} KB file · ${payload} KB base64 payload (forum cap ${FORUM_MAX_KB} KB)`;
}

function forumCopyMeta(copy) {
  const still = state.mediaType === "gif" ? " · still frame" : "";
  return `${forumKind(copy.mime)} q ${copy.quality} · ${copy.width} × ${copy.height} · octra.forum would store this${still}`;
}

// the loop octra.forum's compressImageFile() runs on the file it is handed
async function forumStoredCopy(source) {
  const scaled = createCanvas(1, 1);
  const context = getCanvasContext(scaled);

  for (const maxDim of FORUM_SCALES) {
    let width = source.width;
    let height = source.height;

    if (width > maxDim || height > maxDim) {
      const scale = maxDim / Math.max(width, height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
    }

    scaled.width = width;
    scaled.height = height;
    context.clearRect(0, 0, width, height);
    context.drawImage(source, 0, 0, width, height);

    // the forum tries the mimes and qualities one after the other; the encodes
    // are independent, so run this size's attempts together and still pick the
    // first fitting one in the forum's order
    const attempts = FORUM_MIMES.flatMap((mime) =>
      FORUM_QUALITIES.map((quality) => ({ mime, quality })),
    );
    const blobs = await Promise.all(attempts.map((attempt) => canvasToBlob(scaled, attempt.mime, attempt.quality)));

    for (let index = 0; index < attempts.length; index += 1) {
      const blob = blobs[index];
      const attempt = attempts[index];

      if (blob && blob.type === attempt.mime && blob.size <= FORUM_MAX_RAW_BYTES) {
        return { blob, mime: attempt.mime, quality: attempt.quality, width, height };
      }
    }
  }

  return null;
}

function scheduleForumCheck(settings) {
  window.clearTimeout(forumCheckTimer);
  forumCheckTimer = null;
  forumCheckJob += 1;
  state.forumCopy = null;
  setForumNote(forumCheckIdleNote(), false);

  if (!forumCheckOn() || settings.mode === "ascii" || !hasLoadedMedia()) {
    return;
  }

  const job = forumCheckJob;
  forumCheckTimer = window.setTimeout(() => {
    refreshForumCopy(job, settings);
  }, FORUM_CHECK_DELAY);
}

async function refreshForumCopy(job, settings) {
  const key = forumCheckKey(settings);
  let entry = forumCheckCache.key === key ? forumCheckCache.entry : null;

  if (!entry) {
    const source = state.finalCanvas;

    if (!source || job !== forumCheckJob) {
      return;
    }

    const copy = await forumStoredCopy(source);

    if (job !== forumCheckJob) {
      return;
    }

    if (!copy) {
      setForumNote("too large for octra.forum's ladder", true);
      return;
    }

    const bitmap = await createImageBitmap(copy.blob);

    if (job !== forumCheckJob) {
      return;
    }

    const canvas = createCanvas(bitmap.width, bitmap.height);
    getCanvasContext(canvas).drawImage(bitmap, 0, 0);
    entry = { canvas, copy };
    forumCheckCache = { key, entry };
  }

  if (job !== forumCheckJob || !forumCheckOn()) {
    return;
  }

  state.forumCopy = entry;
  // the stored copy is lossy, so it is scaled smoothly: no two-tone pixelating
  elements.previewStage.className = "preview-stage has-image mode-image";
  drawPreview();
  elements.renderMeta.textContent = forumCopyMeta(entry.copy);
  setForumNote(forumCopySummary(entry.copy), true);
}

function getOutputMode() {
  return document.querySelector("input[name='outputMode']:checked").value;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// the artwork size the render is about to produce (updateButtons runs before
// the canvas is rebuilt, so it is derived from the image and the size control)
function getArtworkOutputSize() {
  if (state.mediaType === "image" && state.image) {
    return limitArtworkSize(state.image.naturalWidth, state.image.naturalHeight);
  }

  if (state.mediaType === "gif" && state.gifFrames.length > 0) {
    const first = state.gifFrames[0].imageData;
    return { width: first.width, height: first.height };
  }

  return null;
}

function downloadLabel(isAscii) {
  const isGif = state.mediaType === "gif";

  if (isAscii) {
    return isGif ? "download ascii gif" : "download ascii png";
  }

  // the size is in the label so the button says what it saves
  const size = getArtworkOutputSize();
  const dims = size ? `${size.width} × ${size.height} ` : "";
  return `download ${dims}${isGif ? "gif" : "png"}`;
}

function updateButtons() {
  const hasMedia = hasLoadedMedia();
  const isAscii = getOutputMode() === "ascii";
  const needsMedia = hasMedia ? "" : "load an image first";
  // artwork: the image download is the primary and spans a row, crop & scale
  // sits under it, download txt is only there in ascii mode where it takes the
  // primary slot instead (see octrifier.css)
  elements.buttonRow.classList.toggle("is-ascii", isAscii);
  elements.openCrop.disabled = state.mediaType !== "image" || !state.image;
  elements.openCrop.title = elements.openCrop.disabled ? "still images only" : "crop a square and pick its size";
  elements.downloadImage.disabled = !hasMedia;
  elements.downloadImage.title = needsMedia;
  elements.downloadImage.textContent = downloadLabel(isAscii);
  elements.downloadImage.classList.toggle("secondary-button", isAscii);
  elements.downloadText.hidden = !isAscii;
  elements.downloadText.disabled = !hasMedia;
  elements.downloadText.title = needsMedia;
  elements.downloadText.classList.toggle("secondary-button", !isAscii);
  elements.resetControls.title = "put every control back to its default";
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
    state.gifBaseFrames = [];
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
    state.gifBaseFrames = limitGifFrames(gif.frames, ARTWORK_MAX_SIDE);
    state.gifFrames = limitGifFrames(state.gifBaseFrames, getArtworkMaxSide());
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

// gif frames come out of the decoder at the file's own size: scale them to the
// artwork limit with smoothing so they are re-processed at that size
function limitGifFrames(frames, maxSide = getArtworkMaxSide()) {
  const first = frames[0];

  if (!first) {
    return frames;
  }

  const { width, height } = limitArtworkSize(first.imageData.width, first.imageData.height, maxSide);

  if (width === first.imageData.width && height === first.imageData.height) {
    return frames;
  }

  return frames.map((frame) => {
    const canvas = createCanvas(width, height);
    const context = getCanvasContext(canvas);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(imageDataToCanvas(frame.imageData), 0, 0, width, height);
    return { ...frame, imageData: context.getImageData(0, 0, width, height) };
  });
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

function openCropDialog() {
  if (state.mediaType !== "image" || !state.image) {
    return;
  }

  const maxCropSize = Math.min(state.image.naturalWidth, state.image.naturalHeight);
  cropState.size = maxCropSize;
  cropState.x = (state.image.naturalWidth - maxCropSize) / 2;
  cropState.y = (state.image.naturalHeight - maxCropSize) / 2;
  elements.cropSize.max = maxCropSize;
  elements.cropSize.value = maxCropSize;
  updateCropScaleLabel();
  elements.cropDialog.showModal();
  resizeCropCanvas();
}

function closeCropDialog() {
  cropState.dragging = false;
  elements.cropCanvas.classList.remove("is-dragging");
  elements.cropDialog.close();
}

function resizeCropCanvas() {
  if (!state.image || !elements.cropDialog.open) {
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

function updateCropScaleLabel() {
  const size = getCropOutputSize();
  elements.applyCrop.textContent = `apply ${size} × ${size}`;
}

function updateCropSize() {
  const nextSize = Number(elements.cropSize.value);
  const centerX = cropState.x + cropState.size / 2;
  const centerY = cropState.y + cropState.size / 2;
  cropState.size = nextSize;
  moveCropTo(centerX - nextSize / 2, centerY - nextSize / 2);
}

function applyCrop() {
  if (state.mediaType !== "image" || !state.image) {
    return;
  }

  const outputSize = getCropOutputSize();
  const exportCanvas = document.createElement("canvas");
  const exportContext = exportCanvas.getContext("2d");
  exportCanvas.width = outputSize;
  exportCanvas.height = outputSize;
  exportContext.imageSmoothingEnabled = true;
  exportContext.imageSmoothingQuality = "high";
  exportContext.drawImage(
    state.image,
    cropState.x,
    cropState.y,
    cropState.size,
    cropState.size,
    0,
    0,
    outputSize,
    outputSize
  );

  const image = new Image();

  image.addEventListener("load", () => {
    state.image = image;
    state.imageName = buildCropName();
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
    closeCropDialog();
    render();
  });

  image.src = exportCanvas.toDataURL("image/png");
}

function setOutputMode(mode) {
  elements.outputMode.forEach((control) => {
    control.checked = control.value === mode;
  });
}

// the controls as the page ships them: reset puts every control back to the
// value it had at load, leaving the loaded image alone
let controlDefaults = null;

function captureControlDefaults() {
  return {
    outputMode: document.querySelector("input[name='outputMode']:checked").value,
    flipPalette: elements.flipPalette.checked,
    imageScale: elements.imageScale.value,
    processor: elements.processor.value,
    threshold: elements.threshold.value,
    ditherSpread: elements.ditherSpread.value,
    ditherStyle: elements.ditherStyle.value,
    ditherScale: elements.ditherScale.value,
    blueFade: elements.blueFade.value,
    charset: elements.charset.value,
    autoCellSize: elements.autoCellSize.checked,
    cellSize: elements.cellSize.value,
    fontSize: elements.fontSize.value,
    forumCheck: elements.forumCheck.checked,
  };
}

function atControlDefaults() {
  if (!controlDefaults) {
    return true;
  }

  const current = captureControlDefaults();
  return Object.keys(controlDefaults).every((key) => {
    // auto cell size rewrites the slider from the loaded image, so it is not a
    // user change while the box is ticked
    if (key === "cellSize" && current.autoCellSize) {
      return true;
    }

    return current[key] === controlDefaults[key];
  });
}

// the only feedback reset has: the panel it resets flashes once
function flashControlPanel() {
  const panel = elements.controlPanel;

  if (!panel) {
    return;
  }

  panel.classList.remove("is-reset");
  void panel.offsetWidth;
  panel.classList.add("is-reset");
}

function resetControls() {
  if (!controlDefaults) {
    return;
  }

  setOutputMode(controlDefaults.outputMode);
  elements.flipPalette.checked = controlDefaults.flipPalette;
  elements.imageScale.value = controlDefaults.imageScale;
  elements.processor.value = controlDefaults.processor;
  elements.threshold.value = controlDefaults.threshold;
  elements.ditherSpread.value = controlDefaults.ditherSpread;
  elements.ditherStyle.value = controlDefaults.ditherStyle;
  elements.ditherScale.value = controlDefaults.ditherScale;
  elements.blueFade.value = controlDefaults.blueFade;
  elements.charset.value = controlDefaults.charset;
  elements.autoCellSize.checked = controlDefaults.autoCellSize;
  elements.cellSize.value = controlDefaults.cellSize;
  elements.fontSize.value = controlDefaults.fontSize;
  elements.forumCheck.checked = controlDefaults.forumCheck;
  applyImageScale();
  flashControlPanel();
}

// the size control moved: gif frames are derived again from the frames
// capped at full size, everything derived from the old size is dropped
function applyImageScale() {
  if (state.mediaType === "gif" && state.gifBaseFrames.length > 0) {
    cancelGifRenderJob();
    stopGifAnimation();
    state.gifFrames = limitGifFrames(state.gifBaseFrames, getArtworkMaxSide());
    state.gifPreviewFrames = [];
    state.gifAsciiFrames = [];
    state.gifImageSettings = null;
    state.gifAsciiSettings = null;
    state.gifFrameIndex = 0;
  }

  render();
}

function buildCropName() {
  const base = state.imageName
    .replace(/\.[^.]+$/, "")
    .replace(/-crop(-\d+)?$/i, "")
    .replace(/[^a-z0-9_-]+/gi, "-")
    .toLowerCase();
  const size = getCropOutputSize();
  const suffix = size === cropDefaultSize ? "" : `-${size}`;
  return `${base || "image"}-crop${suffix}.png`;
}

async function downloadCanvas() {
  if (!hasLoadedMedia()) {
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
  controlDefaults = captureControlDefaults();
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
    if (elements.cropDialog?.open) {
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
    elements.ditherScale,
    elements.blueFade,
    elements.charset,
    elements.autoCellSize,
    elements.cellSize,
    elements.fontSize,
  ].forEach((control) => {
    control.addEventListener("input", render);
    control.addEventListener("change", render);
  });

  elements.imageScale.addEventListener("change", applyImageScale);
  elements.downloadImage.addEventListener("click", downloadCanvas);
  elements.resetControls.addEventListener("click", resetControls);
  elements.controlPanel.addEventListener("animationend", (event) => {
    if (event.animationName === "control-reset") {
      elements.controlPanel.classList.remove("is-reset");
    }
  });
  elements.forumCheck.addEventListener("change", render);
  elements.downloadText.addEventListener("click", downloadAsciiText);
  elements.openCrop.addEventListener("click", openCropDialog);
  elements.closeCropDialog.addEventListener("click", closeCropDialog);
  elements.cancelCrop.addEventListener("click", closeCropDialog);
  elements.applyCrop.addEventListener("click", applyCrop);
  elements.cropSize.addEventListener("input", updateCropSize);
  elements.cropScale.addEventListener("change", updateCropScaleLabel);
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
