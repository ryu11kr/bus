/* 버스첩 — 사진 크기 조정 · 대비/선명도 자동 보정 · 공유 링크용 WebP/JPEG 압축 */

export const PHOTO_MAX_WIDTH = 1680;
const PHOTO_JPEG_QUALITY = 0.9;
/** api/_lib/linkStopPayload.js MAX_PHOTO_DATA_URL 과 동일 — 공유 링크용 */
export const PHOTO_LINK_DATA_URL_MAX = 900_000;
/** Vercel POST 본문 한도(약 4.5MB) — JSON 전체 크기 예산 (iOS·카톡 인앱 포함) */
export const LINK_PUBLISH_JSON_BUDGET = 2_800_000;
/** 링크 공유 업로드 — 확대해도 시간표 글씨가 읽힐 긴 변(px). 초과 시만 축소 */
const LINK_SHARE_MAX_LONG_EDGE = 1560;

/** @type {boolean | undefined} */
let webpCanvasExportSupported;

export function formatPhotoDateTime(iso) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()} ${d.getHours()}:${min}`;
  } catch {
    return "";
  }
}

export function effectivePhotoMaxWidth() {
  const narrow =
    window.matchMedia("(max-width: 768px)").matches ||
    /iPhone|iPad|Android/i.test(navigator.userAgent);
  return narrow ? Math.min(PHOTO_MAX_WIDTH, 1280) : PHOTO_MAX_WIDTH;
}

function yieldToUi() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}

/** @param {File} file */
async function loadImageSourceFromFile(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return { kind: "bitmap", source: await createImageBitmap(file) };
    } catch {
      // Fallback to HTMLImageElement
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("image-load"));
      el.src = url;
    });
    return { kind: "image", source: img };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** @param {string} dataUrl */
function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("image-load"));
    el.src = dataUrl;
  });
}

/**
 * @param {CanvasImageSource} source
 * @param {number} maxLongEdge
 */
function rasterizeToMaxLongEdgeCanvas(source, maxLongEdge) {
  const srcW = source.width;
  const srcH = source.height;
  const long = Math.max(srcW, srcH);
  const scale = long > maxLongEdge ? maxLongEdge / long : 1;
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, w, h);
  return { canvas, w, h };
}

/** @param {HTMLCanvasElement} canvas */
function canvasSupportsWebpExport(canvas) {
  if (webpCanvasExportSupported !== undefined) return webpCanvasExportSupported;
  try {
    webpCanvasExportSupported = canvas.toDataURL("image/webp", 0.5).startsWith("data:image/webp");
  } catch {
    webpCanvasExportSupported = false;
  }
  return webpCanvasExportSupported;
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {number} maxLen
 * @param {{ preferWebp?: boolean, minWidth?: number, minHeight?: number, qualityStart?: number, qualityFloor?: number, scaleFactor?: number }} [opts]
 */
async function fitCanvasDataUrlToByteLimit(canvas, maxLen, opts = {}) {
  const {
    preferWebp = false,
    minWidth = 480,
    minHeight = 360,
    qualityStart = PHOTO_JPEG_QUALITY,
    qualityFloor = 0.45,
    scaleFactor = 0.82,
  } = opts;
  const limit = Math.max(40_000, Math.min(PHOTO_LINK_DATA_URL_MAX, maxLen));
  const useWebp = preferWebp && canvasSupportsWebpExport(canvas);
  const mime = useWebp ? "image/webp" : "image/jpeg";
  let work = canvas;
  let quality = useWebp ? Math.min(0.9, qualityStart) : qualityStart;
  const qualityStep = useWebp ? 0.055 : 0.07;
  const floor = useWebp ? Math.max(qualityFloor, 0.48) : qualityFloor;
  const afterScaleQuality = useWebp ? 0.8 : 0.78;

  for (let attempt = 0; attempt < 18; attempt++) {
    const url = work.toDataURL(mime, quality);
    if (url.length <= limit) return url;
    if (quality > floor) {
      quality = Math.max(floor, quality - qualityStep);
      await yieldToUi();
      continue;
    }
    const nw = Math.max(minWidth, Math.round(work.width * scaleFactor));
    const nh = Math.max(minHeight, Math.round(work.height * scaleFactor));
    if (nw >= work.width && nh >= work.height) break;
    const scaled = document.createElement("canvas");
    scaled.width = nw;
    scaled.height = nh;
    const ctx = scaled.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(work, 0, 0, nw, nh);
    work = scaled;
    quality = afterScaleQuality;
    await yieldToUi();
  }
  const last = work.toDataURL(mime, useWebp ? 0.44 : 0.4);
  if (last.length <= limit) return last;
  throw new Error("photo-too-large");
}

async function encodeCanvasForLinkUpload(canvas, maxLen) {
  return fitCanvasDataUrlToByteLimit(canvas, maxLen, {
    preferWebp: true,
    minWidth: 520,
    minHeight: 390,
    qualityStart: 0.9,
    qualityFloor: 0.5,
    scaleFactor: 0.88,
  });
}

async function encodeCanvasToShareableJpeg(canvas, maxLen = PHOTO_LINK_DATA_URL_MAX) {
  return fitCanvasDataUrlToByteLimit(canvas, maxLen, { preferWebp: false });
}

/**
 * @param {Uint8ClampedArray} pixels
 * @param {number} width
 * @param {number} height
 * @param {number} strength
 */
async function sharpenRgbInPlaceAsync(pixels, width, height, strength) {
  const src = new Uint8ClampedArray(pixels);
  const row = width * 4;
  const yStep = Math.max(8, Math.floor(height / 12));
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * row + x * 4;
      for (let c = 0; c < 3; c++) {
        const center = src[i + c];
        const neighbors =
          src[i + c - row] + src[i + c + row] + src[i + c - 4] + src[i + c + 4];
        const v = center + strength * (4 * center - neighbors);
        pixels[i + c] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
      }
    }
    if (y > 1 && y % yStep === 0) await yieldToUi();
  }
}

/** 밝기에 맞춰 대비·선명도 자동 조절 */
/** @param {CanvasRenderingContext2D} ctx */
async function autoOptimizePhotoOnCanvas(ctx, width, height) {
  const imageData = ctx.getImageData(0, 0, width, height);
  const px = imageData.data;
  let lumSum = 0;
  let samples = 0;
  for (let i = 0; i < px.length; i += 16) {
    lumSum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    samples += 1;
  }
  const meanLum = samples ? lumSum / samples : 128;
  let contrast = 1.16;
  let brightness = 8;
  let sharpen = 0.48;
  let gamma = 1;
  if (meanLum < 95) {
    contrast = 1.24;
    brightness = 18;
    sharpen = 0.44;
    gamma = 0.88;
  } else if (meanLum > 175) {
    contrast = 1.1;
    brightness = -4;
    sharpen = 0.38;
    gamma = 1.05;
  }

  const step = Math.max(65536, Math.floor(px.length / 8));
  for (let i = 0; i < px.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      let v = px[i + c] / 255;
      if (gamma !== 1) v = Math.pow(v, gamma);
      v = (v * 255 - 128) * contrast + 128 + brightness;
      px[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
    if (i > 0 && i % step === 0) await yieldToUi();
  }

  await sharpenRgbInPlaceAsync(px, width, height, sharpen);
  ctx.putImageData(imageData, 0, 0);
}

/**
 * 저장용 사진: 크기 맞춤 + 대비·선명 보정
 * @param {File} file
 * @param {number} maxWidth
 * @param {(phase: "enhance" | "encode") => void} [progress]
 */
export async function compressImageFile(file, maxWidth, progress) {
  const loaded = await loadImageSourceFromFile(file);
  const srcW = loaded.source.width;
  const srcH = loaded.source.height;
  const scale = Math.min(1, maxWidth / srcW);
  const w = Math.round(srcW * scale);
  const h = Math.round(srcH * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(loaded.source, 0, 0, w, h);
  if (loaded.kind === "bitmap" && loaded.source.close) loaded.source.close();
  progress?.("enhance");
  try {
    await autoOptimizePhotoOnCanvas(ctx, w, h);
  } catch (error) {
    console.warn("photo enhance skipped", error);
  }
  progress?.("encode");
  await yieldToUi();
  return encodeCanvasToShareableJpeg(canvas);
}

/**
 * 링크 공유 업로드용 WebP/JPEG 축소
 * @param {string} thumb
 * @param {number} [maxLen]
 */
export async function shrinkPhotoThumbForLink(thumb, maxLen = PHOTO_LINK_DATA_URL_MAX) {
  if (typeof thumb !== "string" || !thumb.startsWith("data:image/")) {
    throw new Error("invalid_photo_thumb");
  }
  const limit = Math.max(40_000, Math.min(PHOTO_LINK_DATA_URL_MAX, maxLen));
  const img = await loadImageFromDataUrl(thumb);
  const longEdge = Math.max(img.width, img.height);
  if (
    thumb.startsWith("data:image/webp") &&
    thumb.length <= limit &&
    longEdge <= LINK_SHARE_MAX_LONG_EDGE
  ) {
    return thumb;
  }
  const { canvas, w, h } = rasterizeToMaxLongEdgeCanvas(img, LINK_SHARE_MAX_LONG_EDGE);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  try {
    await autoOptimizePhotoOnCanvas(ctx, w, h);
  } catch (error) {
    console.warn("link share enhance skipped", error);
  }
  await yieldToUi();
  return encodeCanvasForLinkUpload(canvas, limit);
}
