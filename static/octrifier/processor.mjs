export const charsets = {
  dense: " .:-=+*#%@",
  blocks: "  .░▒▓█",
  binary: " █",
  octra: " OCTRA#@",
};

export const asciiSizing = {
  maxColumns: 120,
  maxRows: 80,
  minCellSize: 2,
};

const rootHalf = Math.sqrt(0.5);

const bayer8 = [
  [0, 48, 12, 60, 3, 51, 15, 63],
  [32, 16, 44, 28, 35, 19, 47, 31],
  [8, 56, 4, 52, 11, 59, 7, 55],
  [40, 24, 36, 20, 43, 27, 39, 23],
  [2, 50, 14, 62, 1, 49, 13, 61],
  [34, 18, 46, 30, 33, 17, 45, 29],
  [10, 58, 6, 54, 9, 57, 5, 53],
  [42, 26, 38, 22, 41, 25, 37, 21],
];

export function hexToRgb(hex) {
  const value = hex.replace("#", "");
  return {
    r: Number.parseInt(value.slice(0, 2), 16),
    g: Number.parseInt(value.slice(2, 4), 16),
    b: Number.parseInt(value.slice(4, 6), 16),
  };
}

export function rgbToCss({ r, g, b }) {
  return `rgb(${r}, ${g}, ${b})`;
}

export function luminance(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function processImageData(source, settings) {
  const pixels = source.data;

  for (let index = 0; index < pixels.length; index += 4) {
    const x = (index / 4) % source.width;
    const y = Math.floor(index / 4 / source.width);
    const light = luminance(pixels[index], pixels[index + 1], pixels[index + 2]);
    let nextColor;

    if (settings.processor === "smooth") {
      nextColor = blendColor(settings.blue, settings.white, light / 255);
    } else if (settings.processor === "threshold") {
      nextColor = light >= settings.threshold ? settings.white : settings.blue;
    } else if (settings.processor === "dither") {
      const activeThreshold =
        settings.threshold + getDitherOffset(settings.ditherStyle, x, y, settings.ditherSpread);
      nextColor = light >= activeThreshold ? settings.white : settings.blue;
    } else {
      throw new Error(`Unknown processor: ${settings.processor}`);
    }

    nextColor = applyFlashbang(nextColor, settings.flashbang);
    pixels[index] = nextColor.r;
    pixels[index + 1] = nextColor.g;
    pixels[index + 2] = nextColor.b;
  }

  return source;
}

export function renderAsciiFromImageData(source, settings) {
  const { width, height, data } = source;
  const cell = getAsciiCellMetrics(settings.cellSize, settings.characterAspect);
  const columns = Math.max(1, Math.ceil(width / cell.width));
  const rows = Math.max(1, Math.ceil(height / cell.height));
  const lines = [];

  for (let row = 0; row < rows; row += 1) {
    let line = "";

    for (let column = 0; column < columns; column += 1) {
      const sample = sampleCell(data, width, height, column, row, cell);
      const charIndex = Math.round((1 - sample / 255) * (settings.charset.length - 1));
      line += settings.charset[charIndex];
    }

    lines.push(line);
  }

  return {
    cellHeight: cell.height,
    cellWidth: cell.width,
    columns,
    rows,
    text: lines.join("\n"),
  };
}

export function getAutoAsciiCellSize(width, height, characterAspect) {
  assertPositiveNumber(characterAspect, "characterAspect");

  const fittedCellSize = Math.ceil(
    Math.max(width / asciiSizing.maxColumns, (height * characterAspect) / asciiSizing.maxRows)
  );

  return Math.max(asciiSizing.minCellSize, fittedCellSize);
}

export function getAsciiCellMetrics(cellSize, characterAspect) {
  assertPositiveNumber(cellSize, "cellSize");
  assertPositiveNumber(characterAspect, "characterAspect");

  return {
    height: cellSize / characterAspect,
    width: cellSize,
  };
}

function blendColor(start, end, amount) {
  return {
    r: Math.round(start.r + (end.r - start.r) * amount),
    g: Math.round(start.g + (end.g - start.g) * amount),
    b: Math.round(start.b + (end.b - start.b) * amount),
  };
}

function getDitherOffset(style, x, y, spread) {
  switch (style) {
    case "ordered":
      return centeredThreshold(bayerValue(x, y), spread);
    case "bayer-coarse":
      return centeredThreshold(bayerValue(Math.floor(x / 2), Math.floor(y / 2)), spread);
    case "diagonal-hatch":
      return centeredThreshold(diagonalHatchValue(x, y), spread);
    case "dot-matrix":
      return centeredThreshold(radialDotValue(x, y, 8, 0), spread);
    case "newspaper-halftone":
      return centeredThreshold(rotatedRadialDotValue(x, y, 12), spread);
    case "chunky-pixel":
      return centeredThreshold(bayerValue(Math.floor(x / 6), Math.floor(y / 6)), spread);
    default:
      throw new Error(`Unknown dither style: ${style}`);
  }
}

function centeredThreshold(value, spread) {
  return (value - 0.5) * spread;
}

function bayerValue(x, y) {
  return bayer8[positiveModulo(y, 8)][positiveModulo(x, 8)] / 63;
}

function diagonalHatchValue(x, y) {
  const stripe = positiveModulo(x + y, 14);
  const crossStripe = positiveModulo(x - y, 28);
  const lineValue = stripe <= 1 ? 0.08 : stripe <= 4 ? 0.36 : 0.78;
  const crossValue = crossStripe <= 1 ? 0.18 : 0.72;
  return clamp01(lineValue * 0.78 + crossValue * 0.22);
}

function radialDotValue(x, y, cellSize, phase) {
  const center = cellSize / 2 - 0.5;
  const u = positiveModulo(x + phase, cellSize) - center;
  const v = positiveModulo(y + phase, cellSize) - center;
  const distance = Math.sqrt(u * u + v * v) / (center * rootHalf);
  return clamp01(distance);
}

function rotatedRadialDotValue(x, y, cellSize) {
  const rotatedX = (x + y) * 0.70710678118;
  const rotatedY = (y - x) * 0.70710678118;
  return radialDotValue(rotatedX, rotatedY, cellSize, cellSize / 4);
}

function applyFlashbang(color, intensity) {
  assertPositiveNumber(intensity, "flashbang");

  if (intensity === 1) {
    return color;
  }

  return {
    r: brightenChannel(color.r, intensity),
    g: brightenChannel(color.g, intensity),
    b: brightenChannel(color.b, intensity),
  };
}

function brightenChannel(value, intensity) {
  return Math.round(255 - (255 - value) / intensity);
}

function positiveModulo(value, size) {
  return ((Math.floor(value) % size) + size) % size;
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

function sampleCell(data, width, height, column, row, cell) {
  const startX = Math.floor(column * cell.width);
  const startY = Math.floor(row * cell.height);
  const endX = Math.min(Math.ceil((column + 1) * cell.width), width);
  const endY = Math.min(Math.ceil((row + 1) * cell.height), height);
  let sum = 0;
  let count = 0;

  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const index = (y * width + x) * 4;
      const alpha = data[index + 3] / 255;
      const light = luminance(data[index], data[index + 1], data[index + 2]);
      sum += light * alpha + 255 * (1 - alpha);
      count += 1;
    }
  }

  return sum / count;
}

function assertPositiveNumber(value, name) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}
