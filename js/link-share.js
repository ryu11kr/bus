/* 버스첩 — 정류장 링크 공유 · 링크 열기 · 앱 주소/QR 공유 */
import { setBusStatus } from "./modal.js";
import {
  LINK_PUBLISH_JSON_BUDGET,
  PHOTO_LINK_DATA_URL_MAX,
  shrinkPhotoThumbForLink,
} from "./photo-processor.js";
import {
  displayPhotoLabel,
  getActivePhotoId,
  getActiveStop,
  getStopPhotos,
  maxPhotosPerStop,
  normalizeStopPhotos,
  setActivePhotoId,
  setActiveStopId,
  setLinkViewStop,
} from "./stop-store.js";

const BUS_LINK_TOKEN_CACHE_KEY = "bus-stop-link-tokens-v1";
let linkShareBusyActive = false;

function readStopLinkTokenCache() {
  try {
    const raw = localStorage.getItem(BUS_LINK_TOKEN_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function resolveShareHighlightPhotoId(stop) {
  const photos = getStopPhotos(stop);
  if (!photos.length) return "";
  const activePhotoId = getActivePhotoId();
  if (activePhotoId && photos.some((p) => p.id === activePhotoId)) {
    return activePhotoId;
  }
  return photos[photos.length - 1].id;
}

function buildLinkShareCaption(stop) {
  const photos = getStopPhotos(stop);
  const brand = "버스첩";
  if (!photos.length) return `${brand} - ${stop.name}`;
  const photoId = resolveShareHighlightPhotoId(stop);
  const index = photos.findIndex((p) => p.id === photoId);
  const idx = index >= 0 ? index : photos.length - 1;
  const photo = photos[idx];
  const label = displayPhotoLabel(photo, idx);
  return `${brand} - ${stop.name} - ${label}`;
}

function stopLinkCacheKey(stop) {
  return `${stop.id}|${stop.updatedAt || ""}|${resolveShareHighlightPhotoId(stop)}`;
}

function rememberStopLinkToken(stop, token) {
  if (!stop?.id || !token) return;
  const cache = readStopLinkTokenCache();
  cache[stopLinkCacheKey(stop)] = String(token);
  const keys = Object.keys(cache);
  const trim = keys.length > 40 ? keys.slice(-40) : keys;
  const next = {};
  for (const k of trim) next[k] = cache[k];
  try {
    localStorage.setItem(BUS_LINK_TOKEN_CACHE_KEY, JSON.stringify(next));
  } catch {
    /* quota */
  }
}

function cachedStopLinkToken(stop) {
  if (!stop?.id) return null;
  const hit = readStopLinkTokenCache()[stopLinkCacheKey(stop)];
  return hit ? String(hit) : null;
}

async function buildStopPayloadForLinkPublish(stop) {
  const photos = getStopPhotos(stop);
  const count = Math.max(1, photos.length);
  let perPhotoMax = Math.min(
    PHOTO_LINK_DATA_URL_MAX,
    Math.floor(LINK_PUBLISH_JSON_BUDGET / count)
  );

  for (let round = 0; round < 5; round++) {
    const normalized = [];
    for (const p of photos) {
      const photoThumb = await shrinkPhotoThumbForLink(p.photoThumb, perPhotoMax);
      normalized.push({
        id: p.id,
        photoThumb,
        label: p.label || "",
        ocrText: p.ocrText || "",
        sections: Array.isArray(p.sections) ? p.sections : [],
        updatedAt: p.updatedAt || stop.updatedAt,
      });
    }
    const payloadStop = {
      id: stop.id,
      name: stop.name,
      updatedAt: stop.updatedAt,
      photos: normalized,
    };
    const bodySize = JSON.stringify({ stop: payloadStop, highlightPhotoId: "" }).length;
    if (bodySize <= LINK_PUBLISH_JSON_BUDGET) {
      return payloadStop;
    }
    perPhotoMax = Math.max(48_000, Math.floor(perPhotoMax * 0.72));
  }
  throw new Error("photo-too-large");
}

async function publishStopShareLink(stop) {
  const highlightPhotoId = resolveShareHighlightPhotoId(stop);
  const payloadStop = await buildStopPayloadForLinkPublish(stop);
  const body = JSON.stringify({
    stop: payloadStop,
    highlightPhotoId: highlightPhotoId || undefined,
  });
  let res;
  try {
    res = await fetch("/api/link-publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
  } catch {
    throw new Error("네트워크 연결을 확인한 뒤 다시 시도해 주세요.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      res.status === 413 || data.error === "payload_too_large"
        ? "사진이 많거나 커서 링크를 만들 수 없습니다. 사진 수를 줄이거나 다시 찍은 뒤 시도해 주세요."
        : data.error === "server_not_configured"
          ? "서버 설정이 없어 링크를 만들 수 없습니다."
          : data.error === "insert_failed"
            ? "공유 링크 저장에 실패했습니다. Supabase에 bus_link_shares 테이블이 있는지 확인해 주세요."
            : data.error === "invalid_stop"
              ? "공유할 수 있는 사진이 없습니다. 사진을 다시 등록해 주세요."
              : data.error === "too_many_photos"
                ? `한 정류장에는 사진 ${maxPhotosPerStop()}장까지 공유할 수 있습니다.`
                : "공유 링크를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.";
    throw new Error(msg);
  }
  if (!data.token) throw new Error("no_token");
  return String(data.token);
}

function showLinkLoadingView(message, setAppTitleVisible) {
  setAppTitleVisible(false);
  document.body.classList.add("bus-link-loading");
  document.querySelector("#view-list")?.setAttribute("hidden", "");
  document.querySelector("#view-detail")?.setAttribute("hidden", "");
  document.querySelector("#view-app-share")?.setAttribute("hidden", "");
  document.querySelector("#view-service-guide")?.setAttribute("hidden", "");
  const panel = document.querySelector("#view-link-loading");
  const text = document.querySelector(".view-link-loading-text");
  if (text) text.textContent = message || "정류장 준비 중…";
  panel?.removeAttribute("hidden");
}

function hideLinkLoadingView() {
  document.body.classList.remove("bus-link-loading");
  document.querySelector("#view-link-loading")?.setAttribute("hidden", "");
}

function showLinkShareBusy(message) {
  linkShareBusyActive = true;
  setBusStatus("");
  const overlay = document.querySelector("#bus-share-busy");
  const textEl = document.querySelector("#bus-share-busy-text");
  if (overlay && textEl) {
    textEl.textContent = message;
    overlay.hidden = false;
    overlay.setAttribute("aria-busy", "true");
  }
}

function hideLinkShareBusy() {
  if (!linkShareBusyActive) return;
  linkShareBusyActive = false;
  const overlay = document.querySelector("#bus-share-busy");
  if (overlay) {
    overlay.hidden = true;
    overlay.setAttribute("aria-busy", "false");
  }
}

function isIosTouchDevice() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
}

async function invokeNativeShareSheet({ url, caption }) {
  await navigator.share({ url, title: caption });
}

export function getAppPublicShareUrl(pwaConfig) {
  const canonical = document.querySelector('link[rel="canonical"]')?.href?.trim();
  if (canonical) return canonical;
  const fromConfig = typeof pwaConfig?.publicUrl === "string" ? pwaConfig.publicUrl.trim() : "";
  if (fromConfig) {
    return fromConfig.endsWith("/") ? fromConfig : `${fromConfig}/`;
  }
  const u = new URL(location.href);
  u.search = "";
  u.hash = "";
  return u.href;
}

function qrCodeImageUrl(text, size = 512) {
  return `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&margin=14&data=${encodeURIComponent(text)}`;
}

function formatAppShareUrlDisplay(absoluteUrl) {
  try {
    const host = new URL(absoluteUrl).hostname;
    if (host) return host;
  } catch {
    /* ignore */
  }
  return absoluteUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

export async function openStopFromLinkToken(
  token,
  { skipRoute = false } = {},
  callbacks
) {
  if (!token) {
    hideLinkLoadingView();
    callbacks.showListView({ replaceRoute: true });
    return;
  }
  showLinkLoadingView(undefined, callbacks.setAppTitleVisible);
  setBusStatus("");
  try {
    const res = await fetch(`/api/link-open?token=${encodeURIComponent(token)}`, {
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.stop) {
      throw new Error(data.error || "fetch_failed");
    }
    normalizeStopPhotos(data.stop);
    const linkStop = { ...data.stop, _linkView: true };
    setLinkViewStop(linkStop);
    callbacks.setActiveLinkShareToken(String(token));
    setActiveStopId(null);
    setActivePhotoId(null);
    hideLinkLoadingView();
    callbacks.renderStopDetailForStop(linkStop, { skipRoute, linkToken: token });
    setBusStatus("");
  } catch (err) {
    hideLinkLoadingView();
    setLinkViewStop(null);
    callbacks.setActiveLinkShareToken(null);
    setBusStatus(
      err instanceof Error && err.message.includes("서버")
        ? err.message
        : "링크가 만료되었거나 찾을 수 없습니다."
    );
    callbacks.showListView({ skipRoute, replaceRoute: true });
  }
}

export async function shareActiveStopLink(pwaConfig) {
  const stop = getActiveStop();
  if (!stop || !window.busRoutes?.buildLinkUrl) return;
  let token = cachedStopLinkToken(stop);
  let justPublished = false;
  if (!token) {
    showLinkShareBusy("공유 링크 만드는 중…\n(시간표 사진을 서버에 올리는 중)");
    try {
      token = await publishStopShareLink(stop);
      rememberStopLinkToken(stop, token);
      justPublished = true;
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      if (code === "photo-too-large" || code === "invalid_photo_thumb") {
        setBusStatus(
          "사진 용량이 커서 공유 링크를 만들 수 없습니다. 사진을 다시 찍거나 교체한 뒤 시도해 주세요."
        );
      } else {
        setBusStatus(code || "공유 링크를 만들지 못했습니다.");
      }
      return;
    } finally {
      hideLinkShareBusy();
    }
  }
  const url = window.busRoutes.buildLinkUrl(token, getAppPublicShareUrl(pwaConfig));
  const caption = buildLinkShareCaption(stop);
  setBusStatus("");
  try {
    if (navigator.share) {
      await invokeNativeShareSheet({ url, caption });
      return;
    }
  } catch (err) {
    if (err?.name === "AbortError") return;
    if (justPublished && isIosTouchDevice()) {
      setBusStatus("링크는 준비됐습니다. 「정류장 링크 공유」를 한 번 더 눌러 주세요.");
      return;
    }
  }
  try {
    const clipText = `${caption}\n${url}`;
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(clipText);
    } else {
      const ta = document.createElement("textarea");
      ta.value = clipText;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setBusStatus("정류장 링크를 복사했습니다. 카톡 등에 붙여 넣으세요.");
  } catch {
    setBusStatus("링크 복사에 실패했습니다.");
  }
}

export async function shareAppPublicLink(pwaConfig) {
  const url = getAppPublicShareUrl(pwaConfig);
  const title =
    (typeof pwaConfig?.name === "string" && pwaConfig.name.trim()) ||
    "버스첩 - 내 정류장 버스시간표";
  const text = "정류장 버스시간표를 사진으로 저장·공유하는 앱";
  setBusStatus("");
  try {
    if (navigator.share) {
      await navigator.share({ title, text, url });
      return;
    }
  } catch (err) {
    if (err?.name === "AbortError") return;
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      const ta = document.createElement("textarea");
      ta.value = url;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setBusStatus("앱 주소 링크를 복사했습니다. 카톡 등에 붙여 넣으세요.");
  } catch {
    setBusStatus("링크 복사에 실패했습니다.");
  }
}

export function renderAppSharePage(pwaConfig) {
  const url = getAppPublicShareUrl(pwaConfig);
  const displayUrl = formatAppShareUrlDisplay(url);
  const hostEl = document.querySelector("#app-share-url-host");
  const qrImg = document.querySelector("#app-share-qr");
  const shareBtn = document.querySelector("#app-share-url-btn");
  if (hostEl) hostEl.textContent = displayUrl;
  if (shareBtn) shareBtn.setAttribute("aria-label", `${displayUrl} 주소 링크 공유`);
  if (qrImg) {
    qrImg.src = qrCodeImageUrl(url, 512);
    qrImg.alt = `버스첩 앱 주소 QR 코드 — ${displayUrl}`;
  }
}
