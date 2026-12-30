/* 버스첩 — Rock-solid PWA Update Banner & Build Tracker
 * Strictly follows global GEMINI.md rules:
 * - Single source of truth: version.json build number (nextBuild > loadedBuild)
 * - Never fallback loadedBuild to 1 on fetchBuildVersion() failure (keep null)
 * - Never overwrite loadedBuild before user reloads
 * - Separate latestKnownBuild, dismissedBuild, and UPDATE_TARGET_BUILD_KEY
 * - controllerchange reload fires ONLY when user explicitly requested update
 * - Always show banner when buildIncreased is true (regardless of isLocalDev)
 * - Guard against network failure rollback or looping banners
 */
import { pushScrollLock, popScrollLock, persistBusScrollForReload } from "./modal.js";

const VERSION_URL = "./version.json";
const DISMISSED_BUILD_KEY = "bus_dismissed_build";
const UPDATE_TARGET_BUILD_KEY = "bus_update_target_build";
const LAST_CHECK_AT_KEY = "bus_last_update_check_at";
const LAST_BOOT_BUILD_KEY = "bus_last_boot_build";
const LOCAL_POLL_INTERVAL_MS = 3 * 1000;
const PROD_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const EVENT_THROTTLE_MS = 60 * 1000;
const CORE_SHELL_ASSETS = [
  "./",
  "./index.html",
  "./guide.html",
  "./css/styles.css",
  "./css/base.css",
  "./css/list.css",
  "./css/cloud.css",
  "./css/detail.css",
  "./css/guide.css",
  "./js/app.js",
  "./js/bus-history.js",
  "./js/bus-guide.js",
  "./js/bus-detail.js",
  "./js/guide.js",
  "./js/app-updater.js",
];

let loadedBuild = readStoredBuild(LAST_BOOT_BUILD_KEY);
let latestKnownBuild = null;
let dismissedBuild = readStoredBuild(DISMISSED_BUILD_KEY);
let swRegistration = null;
let waitingWorker = null;
let reloadRequestedByUser = false;
let isReloading = false;
let checkInFlight = false;
let pollTimer = null;
let lastEventCheckAt = 0;

/** @type {() => boolean} */
let isBusyGuard = () => false;

function isLocalDevHost() {
  const { hostname, protocol } = window.location;
  return protocol.startsWith("http") && (hostname === "localhost" || hostname === "127.0.0.1");
}

function readStoredBuild(key) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function writeStoredBuild(key, value) {
  try {
    if (value === null || value === undefined) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, String(value));
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function readLastCheckAt() {
  try {
    const raw = window.localStorage.getItem(LAST_CHECK_AT_KEY);
    if (!raw) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function writeLastCheckAt(ts = Date.now()) {
  try {
    window.localStorage.setItem(LAST_CHECK_AT_KEY, String(ts));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function shouldRunAutoCheck() {
  if (isLocalDevHost()) return true;
  return Date.now() - readLastCheckAt() >= PROD_CHECK_INTERVAL_MS;
}

export function getLoadedBuild() {
  return loadedBuild;
}

export async function fetchBuildVersion() {
  try {
    const url = `${VERSION_URL}?t=${Date.now()}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    const num = Number(data && data.build);
    if (!Number.isInteger(num) || num <= 0) return null;
    return num;
  } catch {
    return null;
  }
}

function updateBuildBadges(build) {
  if (!Number.isInteger(build) || build <= 0) return;
  const nodes = document.querySelectorAll("[data-build-label]");
  nodes.forEach((el) => {
    el.textContent = `빌드 ${build}`;
  });
}

function showUpdateBanner(targetBuild) {
  const banner = document.getElementById("update-banner");
  const textEl = document.getElementById("update-banner-text");
  if (!banner || !textEl) return;
  if (dismissedBuild !== null && targetBuild <= dismissedBuild) return;
  textEl.textContent = `새 버전(빌드 ${targetBuild})이 준비되었어요`;
  banner.hidden = false;
  document.body.classList.add("has-update-banner");
  const syncHeight = () => {
    const h = Math.ceil(banner.getBoundingClientRect().height);
    if (h > 0) {
      document.documentElement.style.setProperty("--update-banner-h", `${h}px`);
    }
  };
  syncHeight();
  requestAnimationFrame(syncHeight);
}

function hideUpdateBanner() {
  const banner = document.getElementById("update-banner");
  if (banner) banner.hidden = true;
  document.body.classList.remove("has-update-banner");
  document.documentElement.style.setProperty("--update-banner-h", "0px");
}

function showUpdateCompleteModal(completedBuild) {
  const modal = document.getElementById("update-complete-modal");
  const textEl = document.getElementById("update-complete-text");
  const closeBtn = document.getElementById("update-complete-close");
  if (!modal || !textEl || !closeBtn) return;

  textEl.textContent = `빌드 ${completedBuild} 업데이트가 완료되었어요.`;
  modal.hidden = false;
  pushScrollLock();

  const onClose = () => {
    modal.hidden = true;
    popScrollLock();
    closeBtn.removeEventListener("click", onClose);
  };
  closeBtn.addEventListener("click", onClose);
}

async function resetCachesAndReload() {
  if (isReloading) return;
  isReloading = true;
  persistBusScrollForReload();

  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
  } catch {
    /* ignore */
  }

  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((reg) => reg.unregister()));
    }
  } catch {
    /* ignore */
  }

  try {
    await Promise.allSettled(
      CORE_SHELL_ASSETS.map((url) => fetch(url, { cache: "reload" }))
    );
  } catch {
    /* ignore */
  }

  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set("_upd", String(Date.now()));
  window.location.replace(nextUrl.toString());
}

function triggerReloadOnce() {
  void resetCachesAndReload();
}

export async function forceClearCacheAndReload() {
  await resetCachesAndReload();
}

export async function applyUpdate() {
  const targetBuild =
    latestKnownBuild !== null && (loadedBuild === null || latestKnownBuild > loadedBuild)
      ? latestKnownBuild
      : null;

  if (targetBuild !== null) {
    writeStoredBuild(UPDATE_TARGET_BUILD_KEY, targetBuild);
    dismissedBuild = null;
    writeStoredBuild(DISMISSED_BUILD_KEY, null);
  }

  reloadRequestedByUser = true;
  hideUpdateBanner();

  if (waitingWorker) {
    waitingWorker.postMessage({ type: "SKIP_WAITING" });
    setTimeout(() => {
      if (reloadRequestedByUser && !isReloading) triggerReloadOnce();
    }, 1200);
    return;
  }

  if (swRegistration && swRegistration.waiting) {
    waitingWorker = swRegistration.waiting;
    waitingWorker.postMessage({ type: "SKIP_WAITING" });
    setTimeout(() => {
      if (reloadRequestedByUser && !isReloading) triggerReloadOnce();
    }, 1200);
    return;
  }

  if (swRegistration) {
    try {
      await swRegistration.update();
      if (swRegistration.waiting) {
        waitingWorker = swRegistration.waiting;
        waitingWorker.postMessage({ type: "SKIP_WAITING" });
        setTimeout(() => {
          if (reloadRequestedByUser && !isReloading) triggerReloadOnce();
        }, 1200);
        return;
      }
    } catch {
      // Proceed with reload
    }
  }

  triggerReloadOnce();
}

export function dismissUpdateBanner() {
  if (latestKnownBuild !== null) {
    dismissedBuild = latestKnownBuild;
    writeStoredBuild(DISMISSED_BUILD_KEY, dismissedBuild);
  }
  hideUpdateBanner();
}

export async function checkForUpdates() {
  if (checkInFlight) return { status: "busy", build: loadedBuild };
  checkInFlight = true;
  try {
    const nextBuild = await fetchBuildVersion();
    if (nextBuild === null) return { status: "offline", build: loadedBuild };
    writeLastCheckAt();

    if (loadedBuild === null) {
      loadedBuild = nextBuild;
      updateBuildBadges(loadedBuild);
      const pendingTarget = readStoredBuild(UPDATE_TARGET_BUILD_KEY);
      if (pendingTarget !== null && loadedBuild >= pendingTarget) {
        writeStoredBuild(UPDATE_TARGET_BUILD_KEY, null);
        writeStoredBuild(DISMISSED_BUILD_KEY, null);
        dismissedBuild = null;
        showUpdateCompleteModal(loadedBuild);
      }
      return { status: "current", build: loadedBuild };
    }

    if (latestKnownBuild === null || nextBuild > latestKnownBuild) {
      latestKnownBuild = nextBuild;
    }

    const buildIncreased = nextBuild > loadedBuild;
    if (buildIncreased) {
      if (swRegistration) {
        swRegistration.update().catch(() => {});
      }
      showUpdateBanner(nextBuild);
      return { status: "update-available", build: nextBuild };
    }
    return { status: "current", build: loadedBuild };
  } finally {
    checkInFlight = false;
  }
}

export async function checkForUpdatesManual() {
  dismissedBuild = null;
  writeStoredBuild(DISMISSED_BUILD_KEY, null);
  return checkForUpdates();
}

function wireServiceWorker(reg) {
  swRegistration = reg;
  if (reg.waiting && navigator.serviceWorker.controller) {
    waitingWorker = reg.waiting;
    checkForUpdates().catch(() => {});
  }

  reg.addEventListener("updatefound", () => {
    const installing = reg.installing;
    if (!installing) return;
    installing.addEventListener("statechange", () => {
      if (installing.state === "installed" && navigator.serviceWorker.controller) {
        waitingWorker = installing;
        checkForUpdates().catch(() => {});
      }
    });
  });
}

/** @param {{ isBusy?: () => boolean }} [opts] */
export async function initAppUpdater(opts = {}) {
  if (typeof opts.isBusy === "function") {
    isBusyGuard = opts.isBusy;
  }

  const applyBtn = document.getElementById("update-banner-apply");
  const closeBtn = document.getElementById("update-banner-close");
  if (applyBtn) applyBtn.addEventListener("click", () => { applyUpdate().catch(() => {}); });
  if (closeBtn) closeBtn.addEventListener("click", dismissUpdateBanner);

  const manualCheckBtn = document.getElementById("btn-check-app-update");
  const manualStatusEl = document.getElementById("guide-app-update-status");
  if (manualCheckBtn) {
    manualCheckBtn.addEventListener("click", async () => {
      manualCheckBtn.disabled = true;
      if (manualStatusEl) {
        manualStatusEl.hidden = false;
        manualStatusEl.textContent = "업데이트를 확인하는 중…";
      }
      try {
        const res = await checkForUpdatesManual();
        const build = res?.build ?? getLoadedBuild();
        if (manualStatusEl) {
          manualStatusEl.hidden = false;
          if (res?.status === "update-available") {
            manualStatusEl.textContent = `새 버전이 있습니다 (빌드 ${res.build}). 상단 배너에서 업데이트하세요.`;
          } else if (res?.status === "offline") {
            manualStatusEl.textContent = "확인 실패 — 네트워크 연결을 확인한 뒤 다시 시도해 주세요.";
          } else {
            manualStatusEl.textContent = build ? `최신 버전입니다 (빌드 ${build})` : "최신 버전입니다";
          }
        }
      } finally {
        manualCheckBtn.disabled = false;
      }
    });
  }

  if (loadedBuild !== null) {
    updateBuildBadges(loadedBuild);
  }

  try {
    const cleanUrl = new URL(window.location.href);
    if (cleanUrl.searchParams.has("_upd")) {
      cleanUrl.searchParams.delete("_upd");
      window.history.replaceState(window.history.state, document.title, cleanUrl.toString());
    }
  } catch {
    /* ignore */
  }

  const forceClearBtn = document.getElementById("btn-force-clear-cache");
  if (forceClearBtn) {
    forceClearBtn.addEventListener("click", () => {
      forceClearBtn.disabled = true;
      void forceClearCacheAndReload();
    });
  }

  // 1. Capture loadedBuild strictly from version.json (null on failure)
  if (shouldRunAutoCheck()) {
    const initialBuild = await fetchBuildVersion();
    if (initialBuild !== null) {
      writeLastCheckAt();
      loadedBuild = initialBuild;
      latestKnownBuild = initialBuild;
      writeStoredBuild(LAST_BOOT_BUILD_KEY, loadedBuild);
      updateBuildBadges(loadedBuild);

      const pendingTarget = readStoredBuild(UPDATE_TARGET_BUILD_KEY);
      if (pendingTarget !== null && loadedBuild >= pendingTarget) {
        writeStoredBuild(UPDATE_TARGET_BUILD_KEY, null);
        writeStoredBuild(DISMISSED_BUILD_KEY, null);
        dismissedBuild = null;
        showUpdateCompleteModal(loadedBuild);
      }
    }
  }

  // 2. Register Service Worker & listen for controllerchange (user-triggered reload ONLY)
  if (
    "serviceWorker" in navigator &&
    (window.location.protocol === "https:" ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1")
  ) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloadRequestedByUser && !isBusyGuard()) {
        triggerReloadOnce();
      }
    });
    try {
      const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
      wireServiceWorker(reg);
    } catch {
      // SW registration failure should not break the app
    }
  }

  // 3. Re-check on tab resume / online (24h gate in production, 60s event throttle, 3s polling in local dev)
  const triggerCheck = () => {
    if (document.visibilityState !== "visible") return;
    const now = Date.now();
    if (!isLocalDevHost() && now - lastEventCheckAt < EVENT_THROTTLE_MS) return;
    if (!shouldRunAutoCheck()) return;
    lastEventCheckAt = now;
    checkForUpdates().catch(() => {});
  };
  document.addEventListener("visibilitychange", triggerCheck);
  window.addEventListener("online", () => {
    const now = Date.now();
    if (!isLocalDevHost() && now - lastEventCheckAt < EVENT_THROTTLE_MS) return;
    if (!shouldRunAutoCheck()) return;
    lastEventCheckAt = now;
    checkForUpdates().catch(() => {});
  });

  if (isLocalDevHost()) {
    window.addEventListener("focus", triggerCheck);
    window.addEventListener("pageshow", (event) => {
      if (event.persisted || document.visibilityState === "visible") {
        triggerCheck();
      }
    });
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(triggerCheck, LOCAL_POLL_INTERVAL_MS);
  }
}
