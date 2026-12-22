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
const LOCAL_POLL_INTERVAL_MS = 3 * 1000;
const PROD_POLL_INTERVAL_MS = 5 * 60 * 1000;
const MIN_CHECK_GAP_MS = 60 * 1000;

let loadedBuild = null;
let latestKnownBuild = null;
let dismissedBuild = readStoredBuild(DISMISSED_BUILD_KEY);
let swRegistration = null;
let waitingWorker = null;
let reloadRequestedByUser = false;
let isReloading = false;
let checkInFlight = false;
let lastCheckAt = 0;
let pollTimer = null;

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

function triggerReloadOnce() {
  if (isReloading) return;
  isReloading = true;
  persistBusScrollForReload();
  window.location.reload();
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
  if (checkInFlight) return;
  checkInFlight = true;
  lastCheckAt = Date.now();
  try {
    const nextBuild = await fetchBuildVersion();
    if (nextBuild === null) return;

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
      return;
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
    }
  } finally {
    checkInFlight = false;
  }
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

  // 1. Capture loadedBuild strictly from version.json (null on failure)
  const initialBuild = await fetchBuildVersion();
  if (initialBuild !== null) {
    loadedBuild = initialBuild;
    latestKnownBuild = initialBuild;
    updateBuildBadges(loadedBuild);

    const pendingTarget = readStoredBuild(UPDATE_TARGET_BUILD_KEY);
    if (pendingTarget !== null && loadedBuild >= pendingTarget) {
      writeStoredBuild(UPDATE_TARGET_BUILD_KEY, null);
      writeStoredBuild(DISMISSED_BUILD_KEY, null);
      dismissedBuild = null;
      showUpdateCompleteModal(loadedBuild);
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

  // 3. Re-check on tab resume / window focus / iOS bfcache pageshow / online / periodic interval
  const triggerCheck = () => {
    if (document.visibilityState !== "visible") return;
    // 탭 복귀·포커스 이벤트가 연달아 발생해도 요청은 최소 간격(로컬 개발 제외)을 둔다
    if (!isLocalDevHost() && Date.now() - lastCheckAt < MIN_CHECK_GAP_MS) return;
    checkForUpdates().catch(() => {});
  };
  document.addEventListener("visibilitychange", triggerCheck);
  window.addEventListener("focus", triggerCheck);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted || document.visibilityState === "visible") {
      triggerCheck();
    }
  });
  window.addEventListener("online", () => {
    checkForUpdates().catch(() => {});
  });

  const intervalMs = isLocalDevHost() ? LOCAL_POLL_INTERVAL_MS : PROD_POLL_INTERVAL_MS;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(triggerCheck, intervalMs);
}
