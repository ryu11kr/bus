/** @type {{ cachePrefix?: string; name?: string; description?: string } | null} */
let pwaConfig = null;

const updateBtn = document.querySelector("#update-btn");
const installHint = document.querySelector("#install-hint");
const cacheList = document.querySelector("#cache-list");
const refreshCacheBtn = document.querySelector("#refresh-cache");
const netState = document.querySelector("#net-state");
const displayState = document.querySelector("#display-state");
const swState = document.querySelector("#sw-state");
const swVersion = document.querySelector("#sw-version");

let registration = null;
let reloadOnControllerChange = false;
let versionPollId = null;
const watchedRegistrations = new WeakSet();
let lastListedBuild = null;
let registeredTargetBuild = 0;

const PHOTO_MAX_WIDTH = 1680;
const PHOTO_JPEG_QUALITY = 0.9;
/** api/_lib/linkStopPayload.js MAX_PHOTO_DATA_URL 과 동일 — 공유 링크용 */
const PHOTO_LINK_DATA_URL_MAX = 900_000;
/** Vercel POST 본문 한도(약 4.5MB) — JSON 전체 크기 예산 (iOS·카톡 인앱 포함) */
const LINK_PUBLISH_JSON_BUDGET = 2_800_000;
/** 링크 공유 업로드 — 확대해도 시간표 글씨가 읽힐 긴 변(px). 초과 시만 축소 */
const LINK_SHARE_MAX_LONG_EDGE = 1560;

init();

async function init() {
  await loadConfig();
  applyConfigToHero();
  renderNetwork();
  renderDisplayMode();
  void import("./bus-pwa-install.js").then((m) => {
    m.initBusPwaInstall({ setStatus: setBusStatus });
  });
  bindServiceWorker();
  if (window.BusLocalStore) {
    try {
      await window.BusLocalStore.ready();
      await loadBusStateAsync();
    } catch (error) {
      console.error(error);
      busStops = [];
    }
  } else {
    loadBusState();
  }
  initApp();
  window.addEventListener("online", renderNetwork);
  window.addEventListener("offline", renderNetwork);
}

const BUS_STORAGE_KEY = "bus-stops-v2";

/**
 * @typedef {{ id: string, name: string, photoThumb: string, ocrText: string, sections: { title: string | null, lines: string[] }[], updatedAt: string }} BusStop
 */

/** @type {BusStop[]} */
let busStops = [];
/** @type {string | null} */
let activeStopId = null;
/** @type {string | null} */
let activePhotoId = null;
/** @type {string | null} */
let replacePhotoId = null;
/** @type {{ photoThumb: string } | null} */
let pendingStopDraft = null;
/** @type {"new" | "replace" | "rename" | "add-photo" | "replace-photo" | "photo-label" | "rename-photo-label" | null} */
let pendingStopAction = null;
/** @type {string | null} */
let pendingPhotoLabelEditId = null;
/** @type {string | null} */
let pendingNewStopName = null;
/** @type {string | null} */
let replaceStopId = null;
/** 사진 처리 중 — 자동 업데이트 새로고침 방지 */
let photoPipelineBusy = false;
let busRouteSync = true;
/** @type {BusStop | null} */
let linkViewStop = null;
/** 카톡 등 /l/ 링크로 연 뷰 — 뷰어 닫을 때 히스토리 복구용 */
let activeLinkShareToken = null;
/** @type {string | null} */
let lastStateUpdatedAt = null;
/** @type {Promise<unknown> | null} */
let persistBusStateQueue = null;

/** 새 앱 로직은 이 함수에 넣으세요. */
function initApp() {
  if (!document.body.classList.contains("bus-app")) return;

  try {
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  } catch {
    /* ignore */
  }

  bindBusUi();
  bindBusFormModalScrollLock();
  bindBusStatusDialog();
  bindAppShareUi();
  bindPhotoViewer();
  bindSamsungPinchGuard();
  bindAppUpdateUi();
  bindBusHistory();
  try {
    const restore = sessionStorage.getItem("bus-spa-restore");
    if (restore && restore !== "/" && !location.pathname.replace(/\/$/, "")) {
      sessionStorage.removeItem("bus-spa-restore");
      history.replaceState(null, "", restore);
    }
  } catch {
    /* ignore */
  }
  const initialRoute =
    typeof window.busRoutes?.parse === "function" ? window.busRoutes.parse() : { view: "list" };
  const preserveScrollOnBoot = peekBusPendingScrollY() != null;
  busRouteSync = false;
  navigateBusRoute(initialRoute, { skipRoute: true, preserveScroll: preserveScrollOnBoot });
  if (initialRoute.view === "list") {
    commitBusRoute(initialRoute, { replace: true });
    renderStopList();
  } else if (initialRoute.view === "link" && initialRoute.token) {
    history.replaceState(
      { busRoute: busRouteHistoryState(initialRoute) },
      "",
      window.busRoutes.path(initialRoute)
    );
    activeLinkShareToken = String(initialRoute.token);
  } else if (initialRoute.view === "stop" && initialRoute.id) {
    const stopRoute = { view: "stop", id: initialRoute.id };
    if (initialRoute.linkToken) {
      const q = new URLSearchParams();
      q.set("l", initialRoute.linkToken);
      stopRoute.params = q;
    }
    history.replaceState(
      { busRoute: busRouteHistoryState(stopRoute) },
      "",
      window.busRoutes.path(stopRoute)
    );
  } else if (initialRoute.view === "share") {
    history.replaceState(
      { busRoute: busRouteHistoryState(initialRoute) },
      "",
      window.busRoutes.path(initialRoute)
    );
  } else {
    history.replaceState({ busRoute: { view: "list" } }, "", "/");
    commitBusRoute(initialRoute, { replace: false });
  }
  busRouteSync = true;
  syncHomeIntroForCurrentView();
  restoreBusPendingScrollAfterBoot();
  maybeShowAppUpdateCompleteDialog();
}

const APP_VERSION_SEEN_KEY = "bus-app-version-seen-build";
const APP_UPDATE_COMPLETE_KEY = "bus-show-update-complete";
const BUS_PENDING_SCROLL_Y_KEY = "bus-pending-scroll-y";
let appVersionPollId = null;
let appUpdateCompleteDialogBound = false;

function persistBusScrollForReload() {
  try {
    const y = captureBusPageScrollAnchor();
    sessionStorage.setItem(BUS_PENDING_SCROLL_Y_KEY, String(y));
  } catch {
    /* ignore */
  }
}

function peekBusPendingScrollY() {
  try {
    const raw = sessionStorage.getItem(BUS_PENDING_SCROLL_Y_KEY);
    if (raw == null) return null;
    const y = Number(raw);
    return Number.isFinite(y) && y >= 0 ? y : null;
  } catch {
    return null;
  }
}

function clearBusPendingScrollY() {
  try {
    sessionStorage.removeItem(BUS_PENDING_SCROLL_Y_KEY);
  } catch {
    /* ignore */
  }
}

function restoreBusPendingScrollAfterBoot() {
  const y = peekBusPendingScrollY();
  if (y == null) return;
  busPageScrollAnchorY = y;
  busFormModalScrollLockY = y;
  photoViewerScrollLockY = y;
  reinforceBusPageScrollAnchor();
}

function markAppUpdateCompletePending() {
  try {
    sessionStorage.setItem(APP_UPDATE_COMPLETE_KEY, "1");
  } catch {
    /* ignore */
  }
}

function maybeShowAppUpdateCompleteDialog() {
  try {
    if (sessionStorage.getItem(APP_UPDATE_COMPLETE_KEY) !== "1") return;
    sessionStorage.removeItem(APP_UPDATE_COMPLETE_KEY);
  } catch {
    return;
  }
  const dialog = document.querySelector("#app-update-complete-dialog");
  const okBtn = document.querySelector("#app-update-complete-ok");
  if (!dialog || !okBtn) return;

  const releaseAppUpdateCompleteScrollLock = () => {
    if (document.body.classList.contains("bus-modal-scroll-lock")) {
      busPageScrollAnchorY = busPageScrollAnchorY || busFormModalScrollLockY;
      document.body.classList.remove("bus-modal-scroll-lock");
      clearBusPageScrollLockStyleIfIdle();
      reinforceBusPageScrollAnchor();
    }
    clearBusPendingScrollY();
  };

  const lockForAppUpdateCompleteDialog = () => {
    const y = peekBusPendingScrollY() ?? captureBusPageScrollAnchor();
    busFormModalScrollLockY = y;
    busPageScrollAnchorY = y;
    window.scrollTo(0, y);
    if (!document.body.classList.contains("photo-viewer-lock")) {
      document.body.classList.add("bus-modal-scroll-lock");
      document.body.style.top = `-${y}px`;
    }
  };

  if (!appUpdateCompleteDialogBound) {
    appUpdateCompleteDialogBound = true;
    okBtn.addEventListener("click", () => {
      if (dialog.open) dialog.close();
    });
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      dialog.close();
    });
    dialog.addEventListener("close", () => {
      releaseAppUpdateCompleteScrollLock();
    });
  }

  const banner = document.querySelector("#app-update-banner");
  if (banner) banner.hidden = true;

  if (typeof dialog.showModal === "function") {
    lockForAppUpdateCompleteDialog();
    dialog.showModal();
    okBtn.focus();
    reinforceBusPageScrollAnchor();
  }
}

function bindAppUpdateUi() {
  document.querySelector("#app-update-apply")?.addEventListener("click", () => {
    applyAppUpdate();
  });
  bootstrapAppVersionCheck().catch(() => {});
  if (appVersionPollId) clearInterval(appVersionPollId);
  appVersionPollId = window.setInterval(() => {
    checkAppVersionUpdate().catch(() => {});
    syncServiceWorker().catch(() => {});
  }, 20_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      checkAppVersionUpdate().catch(() => {});
      syncServiceWorker().catch(() => {});
    } else {
      collapseListPanelDetails();
    }
  });
  window.addEventListener("pagehide", collapseListPanelDetails);
}

async function fetchAppVersionMeta() {
  const tryUrls = ["/api/app-version", "./version.json"];
  for (const path of tryUrls) {
    try {
      const response = await fetch(`${path}?t=${Date.now()}`, {
        cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
      });
      if (!response.ok) continue;
      const data = await response.json();
      if (data?.build != null) return data;
    } catch {
    }
  }
  return null;
}

/** @returns {{ build?: number, commitSha?: string, updatedAt?: string } | null} */
function readSeenAppVersion() {
  const raw = localStorage.getItem(APP_VERSION_SEEN_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? { build: n } : null;
}

function writeSeenAppVersion(meta) {
  if (!meta?.build) return;
  localStorage.setItem(
    APP_VERSION_SEEN_KEY,
    JSON.stringify({
      build: meta.build,
      commitSha: meta.commitSha || null,
      updatedAt: meta.updatedAt || null,
    })
  );
}

function serverVersionIsNewer(meta, seen) {
  if (!meta?.build || !seen) return false;
  if (meta.commitSha && seen.commitSha) return meta.commitSha !== seen.commitSha;
  if (meta.updatedAt && seen.updatedAt) return meta.updatedAt !== seen.updatedAt;
  return Number(meta.build) !== Number(seen.build);
}

async function bootstrapAppVersionCheck() {
  const meta = await fetchAppVersionMeta();
  if (!meta?.build) return;
  const seen = readSeenAppVersion();
  if (!seen) {
    writeSeenAppVersion(meta);
    return;
  }
  if (serverVersionIsNewer(meta, seen)) {
    showAppUpdateBanner(meta);
  }
}

async function checkAppVersionUpdate() {
  const meta = await fetchAppVersionMeta();
  if (!meta?.build) return;
  const seen = readSeenAppVersion();
  if (!seen) {
    writeSeenAppVersion(meta);
    return;
  }
  if (serverVersionIsNewer(meta, seen)) {
    showAppUpdateBanner(meta);
  }
}

async function purgeInstalledAppCaches() {
  if (!("caches" in window)) return;
  const prefix = cachePrefix();
  try {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((key) => key === prefix || key.startsWith(`${prefix}-`)).map((key) => caches.delete(key))
    );
  } catch (error) {
    console.error(error);
  }
  try {
    const reg = await navigator.serviceWorker?.ready;
    if (reg?.active) {
      reg.active.postMessage({ type: "PURGE_CACHES" });
    }
  } catch {
    /* ignore */
  }
}

function showAppUpdateBanner(meta) {
  const banner = document.querySelector("#app-update-banner");
  if (banner && !banner.hidden) return;
  if (banner) {
    banner.hidden = false;
    if (meta?.build != null) banner.dataset.pendingBuild = String(meta.build);
    if (meta?.commitSha) banner.dataset.pendingSha = meta.commitSha;
  }
  if (updateBtn) {
    updateBtn.hidden = false;
    updateBtn.disabled = false;
    updateBtn.className = "big-btn primary";
  }
  setBusStatus("");
  syncServiceWorker().catch(() => {});
}

async function applyAppUpdate() {
  const banner = document.querySelector("#app-update-banner");
  const pending = banner?.dataset.pendingBuild;
  const pendingSha = banner?.dataset.pendingSha;

  await purgeInstalledAppCaches();

  const finish = async () => {
    const meta = await fetchAppVersionMeta();
    if (meta) writeSeenAppVersion(meta);
    else if (pending || pendingSha) {
      writeSeenAppVersion({
        build: pending ? Number(pending) : 0,
        commitSha: pendingSha || null,
      });
    }
    persistBusScrollForReload();
    markAppUpdateCompletePending();
    const url = new URL(location.href);
    url.searchParams.set("v", pending || String(Date.now()));
    location.replace(url.toString());
  };

  if (registration) {
    try {
      await registration.update();
    } catch {
    }
  }
  if (registration?.waiting) {
    reloadOnControllerChange = true;
    registration.waiting.postMessage({ type: "SKIP_WAITING" });
    window.setTimeout(() => {
      finish();
    }, 400);
    return;
  }
  await finish();
}


function bindBusUi() {
  const fileCamera = document.querySelector("#file-camera");
  const fileAlbum = document.querySelector("#file-album");
  const btnNewCamera = document.querySelector("#btn-new-camera");
  const btnNewAlbum = document.querySelector("#btn-new-album");
  const btnBack = document.querySelector("#btn-back-list");
  const btnShareStop = document.querySelector("#btn-share-stop");
  const btnRename = document.querySelector("#btn-rename-stop");
  const btnAddCamera = document.querySelector("#btn-add-photo-camera");
  const btnAddAlbum = document.querySelector("#btn-add-photo-album");
  const btnDelete = document.querySelector("#btn-delete-stop");
  const nameDialog = document.querySelector("#stop-name-dialog");
  const nameForm = document.querySelector("#stop-name-form");
  const nameCancel = document.querySelector("#stop-name-cancel");
  const photoLabelDialog = document.querySelector("#photo-label-dialog");
  const photoLabelForm = document.querySelector("#photo-label-form");
  const photoLabelCancel = document.querySelector("#photo-label-cancel");

  fileCamera?.addEventListener("change", () => handleBusPhoto(fileCamera));
  fileAlbum?.addEventListener("change", () => handleBusPhoto(fileAlbum));

  btnNewCamera?.addEventListener("click", () => {
    pendingStopAction = "new";
    const input = document.querySelector("#file-camera");
    if (input) input.value = "";
    input?.click();
  });
  btnNewAlbum?.addEventListener("click", () => {
    pendingStopAction = "new";
    const input = document.querySelector("#file-album");
    if (input) input.value = "";
    input?.click();
  });
  btnBack?.addEventListener("click", () => goBackOrList());
  btnShareStop?.addEventListener("click", () => {
    shareActiveStopLink().catch(() => {});
  });

  btnRename?.addEventListener("click", () => {
    const stop = getActiveStop();
    if (!stop) return;
    pendingStopAction = "rename";
    openNameDialog("stop-rename", { stopName: stop.name });
  });

  function beginAddPhoto(useCamera) {
    const stop = getActiveStop();
    if (!stop) return;
    if (getStopPhotos(stop).length >= maxPhotosPerStop()) {
      setBusStatus(`한 정류장에는 사진 ${maxPhotosPerStop()}장까지 넣을 수 있습니다.`);
      return;
    }
    pendingStopAction = "add-photo";
    replaceStopId = stop.id;
    replacePhotoId = null;
    const input = document.querySelector(useCamera ? "#file-camera" : "#file-album");
    if (input) input.value = "";
    input?.click();
  }

  btnAddCamera?.addEventListener("click", () => beginAddPhoto(true));
  btnAddAlbum?.addEventListener("click", () => beginAddPhoto(false));

  btnDelete?.addEventListener("click", () => {
    const stop = getActiveStop();
    if (!stop) return;
    if (!window.confirm(`"${stop.name}" 정류장을 삭제할까요?`)) return;
    busStops = busStops.filter((s) => s.id !== stop.id);
    activeStopId = null;
    saveBusState();
    showListView({ replaceRoute: true });
    renderStopList();
    setBusStatus("정류장을 삭제했습니다.");
  });

  nameCancel?.addEventListener("click", () => {
    abortOpenBusFormDialogFlow();
    nameDialog?.close();
  });

  nameDialog?.addEventListener("cancel", (event) => {
    event.preventDefault();
    abortOpenBusFormDialogFlow();
    if (nameDialog.open) nameDialog.close();
  });

  nameForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = document.querySelector("#stop-name-input");
    const name = input?.value?.trim();
    if (!name) return;

    if (pendingStopAction === "rename") {
      const stop = getActiveStop();
      if (stop) {
        stop.name = name;
        stop.updatedAt = new Date().toISOString();
        saveBusState();
        renderStopDetail(stop.id);
        renderStopList();
        nameDialog?.close();
        setBusStatus("이름을 바꿨습니다.");
      }
    } else if (pendingStopAction === "new" && pendingStopDraft) {
      pendingNewStopName = name;
      pendingStopAction = "new-photo-label";
      nameDialog?.close();
      openPhotoLabelDialog("");
      return;
    }

    pendingStopDraft = null;
    pendingStopAction = null;
    replaceStopId = null;
    replacePhotoId = null;
    pendingNewStopName = null;
    nameDialog?.close();
  });

  photoLabelCancel?.addEventListener("click", () => {
    abortOpenBusFormDialogFlow();
    photoLabelDialog?.close();
  });

  photoLabelDialog?.addEventListener("cancel", (event) => {
    event.preventDefault();
    abortOpenBusFormDialogFlow();
    if (photoLabelDialog.open) photoLabelDialog.close();
  });

  photoLabelForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    const photoLabelInput = document.querySelector("#photo-label-input");
    const photoLabelHelp = document.querySelector("#photo-label-dialog-help");
    const photoLabel = photoLabelInput?.value?.trim();
    if (!photoLabel) {
      if (photoLabelHelp) {
        photoLabelHelp.textContent =
          "버스 번호나 평일·주말처럼 구분할 이름을 적은 뒤 저장을 눌러 주세요.";
      }
      photoLabelInput?.focus();
      return;
    }

    /** @type {string} */
    let statusMessage = "";
    const action = pendingStopAction;
    const draft = pendingStopDraft;
    const newName = pendingNewStopName;
    const editPhotoId = pendingPhotoLabelEditId;
    const addStopId = replaceStopId;

    pendingStopDraft = null;
    pendingStopAction = null;
    replaceStopId = null;
    replacePhotoId = null;
    pendingPhotoLabelEditId = null;
    pendingNewStopName = null;
    if (action === "new-photo-label" && draft && newName) {
      busFormDialogHistoryPushed = false;
    }
    photoLabelDialog?.close();
    syncBusFormModalScrollLock();

    if (action === "rename-photo-label" && editPhotoId) {
      const stop = getActiveStop();
      if (stop) {
        const photos = getStopPhotos(stop);
        const hit = photos.find((p) => p.id === editPhotoId);
        if (hit) hit.label = photoLabel;
        stop.photos = photos;
        stop.updatedAt = new Date().toISOString();
        normalizeStopPhotos(stop);
        saveBusState();
        renderStopDetail(stop.id);
        renderStopList();
        statusMessage = "사진 애칭을 바꿨습니다.";
      }
    } else if (action === "photo-label" && draft && addStopId) {
      const stop = busStops.find((s) => s.id === addStopId);
      if (stop) {
        if (getStopPhotos(stop).length >= maxPhotosPerStop()) {
          statusMessage = `한 정류장에는 사진 ${maxPhotosPerStop()}장까지 넣을 수 있습니다.`;
        } else {
          const photo = photoFromDraft(draft, photoLabel);
          if (!Array.isArray(stop.photos)) stop.photos = getStopPhotos(stop);
          stop.photos.push(photo);
          stop.updatedAt = new Date().toISOString();
          normalizeStopPhotos(stop);
          activeStopId = stop.id;
          activePhotoId = photo.id;
          saveBusState();
          renderStopDetail(stop.id);
          renderStopList();
          statusMessage = "시간표 사진을 추가했습니다.";
        }
      }
    } else if (action === "new-photo-label" && draft && newName) {
      const stop = createStopFromDraft(draft, newName, photoLabel);
      busStops.unshift(stop);
      activeStopId = stop.id;
      activePhotoId = getStopPhotos(stop).at(-1)?.id || null;
      saveBusState();
      renderStopDetail(stop.id);
      renderStopList();
      statusMessage = "정류장을 저장했습니다.";
    }

    if (photoLabelHelp) {
      photoLabelHelp.textContent =
        "버스 번호나 평일·주말처럼, 이 시간표 사진만 구분할 이름을 적어 주세요.";
    }
    if (statusMessage) setBusStatus(statusMessage);
  });
}

/** 삼성 인터넷 등: 홈·목록에서 브라우저 핀치 확대 차단 (뷰어 안만 허용) */
function bindSamsungPinchGuard() {
  if (!document.body.classList.contains("bus-app")) return;

  const allowPinch = (target) =>
    target instanceof Element && Boolean(target.closest("#photo-viewer-stage"));

  const blockTwoFinger = (e) => {
    if (e.touches.length < 2) return;
    if (allowPinch(e.target)) return;
    e.preventDefault();
  };

  document.addEventListener("touchstart", blockTwoFinger, { passive: false, capture: true });
  document.addEventListener("touchmove", blockTwoFinger, { passive: false, capture: true });
}

let photoViewerScrollLockY = 0;
/** 크게보기 열 때 pushState — 뒤로가기는 뷰어만 닫고 상세(뷰) 화면 유지 */
let photoViewerHistoryPushed = false;

/** 정류장 이름·애칭 등 입력 dialog — 뒤로가기는 dialog만 닫고 현재 화면 유지 */
let busFormDialogHistoryPushed = false;
let busFormDialogClosingFromPopstate = false;

let busFormModalScrollLockY = 0;
/** 모달·히스토리·리로드 공통 스크롤 복귀 기준 */
let busPageScrollAnchorY = 0;
let busFormModalScrollLockBound = false;

function isAppUpdateCompleteDialogOpen() {
  return Boolean(document.querySelector("#app-update-complete-dialog")?.open);
}

function isBusFormModalScrollLockHeldByDialog() {
  return isBusFormDialogOpen() || isAppUpdateCompleteDialogOpen();
}

function isBusFormDialogOpen() {
  const ids = ["stop-name-dialog", "photo-label-dialog", "bus-status-dialog"];
  return ids.some((id) => document.querySelector(`#${id}`)?.open);
}

function isOtherBusModalScrollLockOpen() {
  const share = document.querySelector("#bus-share-popup");
  const hint = document.querySelector("#bus-share-hint-dialog");
  return Boolean(share?.open || hint?.open);
}

/* --- document 스크롤 잠금·복원 (모달·사진 뷰어·업데이트·히스토리) --- */

function scrollYFromBodyTopStyle() {
  const top = document.body.style.top;
  if (!top || top === "auto") return NaN;
  const n = parseFloat(top);
  return Number.isFinite(n) ? Math.abs(n) : NaN;
}

/** position:fixed 잠금 중에도 실제 document 스크롤 위치 */
function readBusDocumentScrollY() {
  const fromTop = scrollYFromBodyTopStyle();
  if (document.body.classList.contains("photo-viewer-lock")) {
    return Number.isFinite(fromTop) ? fromTop : photoViewerScrollLockY;
  }
  if (document.body.classList.contains("bus-modal-scroll-lock")) {
    return Number.isFinite(fromTop) ? fromTop : busFormModalScrollLockY;
  }
  return window.scrollY || document.documentElement.scrollTop || 0;
}

function clearBusPageScrollLockStyleIfIdle() {
  if (
    document.body.classList.contains("bus-modal-scroll-lock") ||
    document.body.classList.contains("photo-viewer-lock")
  ) {
    return;
  }
  document.body.style.top = "";
}

function queueBusPageScrollRestore(y) {
  const target = Number.isFinite(y) ? y : busPageScrollAnchorY;
  const apply = () => {
    if (
      document.body.classList.contains("bus-modal-scroll-lock") ||
      document.body.classList.contains("photo-viewer-lock")
    ) {
      return;
    }
    window.scrollTo(0, target);
  };
  requestAnimationFrame(() => requestAnimationFrame(apply));
}

function captureBusPageScrollAnchor() {
  const pending = peekBusPendingScrollY();
  const y = pending != null ? pending : readBusDocumentScrollY();
  busPageScrollAnchorY = Number.isFinite(y) ? y : 0;
  photoViewerScrollLockY = busPageScrollAnchorY;
  busFormModalScrollLockY = busPageScrollAnchorY;
  return busPageScrollAnchorY;
}

function reinforceBusPageScrollAnchor() {
  const y = busPageScrollAnchorY;
  if (!Number.isFinite(y)) return;
  const apply = () => {
    if (
      document.body.classList.contains("bus-modal-scroll-lock") ||
      document.body.classList.contains("photo-viewer-lock")
    ) {
      return;
    }
    window.scrollTo(0, y);
  };
  apply();
  queueBusPageScrollRestore(y);
  window.setTimeout(apply, 50);
  window.setTimeout(() => queueBusPageScrollRestore(y), 150);
}

function syncBusFormModalScrollLock() {
  if (isBusFormModalScrollLockHeldByDialog()) {
    if (
      !document.body.classList.contains("bus-modal-scroll-lock") &&
      !document.body.classList.contains("photo-viewer-lock")
    ) {
      busFormModalScrollLockY = captureBusPageScrollAnchor();
      document.body.classList.add("bus-modal-scroll-lock");
      document.body.style.top = `-${busFormModalScrollLockY}px`;
    }
    return;
  }
  if (
    !isOtherBusModalScrollLockOpen() &&
    document.body.classList.contains("bus-modal-scroll-lock") &&
    !document.body.classList.contains("photo-viewer-lock")
  ) {
    busPageScrollAnchorY = busFormModalScrollLockY || busPageScrollAnchorY;
    document.body.classList.remove("bus-modal-scroll-lock");
    clearBusPageScrollLockStyleIfIdle();
    reinforceBusPageScrollAnchor();
  }
}

/** 정류장 등록·이름/애칭 입력 중단 시 임시 상태·메인 인라인 안내 제거 */
function abortOpenBusFormDialogFlow() {
  pendingStopDraft = null;
  pendingStopAction = null;
  replaceStopId = null;
  replacePhotoId = null;
  pendingNewStopName = null;
  pendingPhotoLabelEditId = null;
  setBusStatus("");
}

function abortBusFormDialogSession() {
  if (!isBusFormDialogOpen()) return;
  abortOpenBusFormDialogFlow();
}

/**
 * @param {string} [closedDialogId]
 */
function syncBusFormDialogHistoryAfterClose(closedDialogId = "") {
  if (busFormDialogClosingFromPopstate) return;
  if (isBusFormDialogOpen()) return;

  const statusDialogClosed = closedDialogId === "bus-status-dialog";

  if (!busFormDialogHistoryPushed) {
    if (statusDialogClosed) ensureActiveStopDetailView();
    return;
  }
  busFormDialogHistoryPushed = false;

  if (statusDialogClosed && activeStopId && !linkViewStop) {
    busRouteSync = false;
    try {
      const route = { view: "stop", id: activeStopId };
      history.replaceState(
        { busRoute: busRouteHistoryState(route) },
        "",
        window.busRoutes.path(route)
      );
    } catch (err) {
      console.error(err);
    }
    busRouteSync = true;
    renderStopDetail(activeStopId, { skipRoute: true });
    return;
  }

  popBusFormDialogHistoryEntry();

  if (statusDialogClosed) ensureActiveStopDetailView();
}

function pushBusFormDialogHistoryEntry() {
  if (busFormDialogHistoryPushed) return;
  try {
    const route =
      typeof window.busRoutes?.parse === "function" ? window.busRoutes.parse() : { view: "list" };
    const base = history.state && typeof history.state === "object" ? history.state : {};
    history.pushState(
      { ...base, busFormDialog: true, busRoute: busRouteHistoryState(route) },
      "",
      location.href
    );
    busFormDialogHistoryPushed = true;
  } catch (err) {
    console.error(err);
  }
}

function closeOpenBusFormDialogs({ syncHistory = false, abortFlow = false } = {}) {
  if (!isBusFormDialogOpen()) return false;
  if (abortFlow) abortBusFormDialogSession();
  const hadHistory = busFormDialogHistoryPushed;
  busFormDialogHistoryPushed = false;
  busFormDialogClosingFromPopstate = true;
  for (const id of ["stop-name-dialog", "photo-label-dialog", "bus-status-dialog"]) {
    const dlg = document.querySelector(`#${id}`);
    if (dlg?.open) dlg.close();
  }
  busFormDialogClosingFromPopstate = false;
  syncBusFormModalScrollLock();
  if (syncHistory && hadHistory) {
    const savedScrollY = busFormModalScrollLockY || captureBusPageScrollAnchor();
    busPageScrollAnchorY = savedScrollY;
    busRouteSync = false;
    try {
      history.back();
    } catch (err) {
      console.error(err);
    }
    busRouteSync = true;
    reinforceBusPageScrollAnchor();
  }
  return true;
}

function closeBusFormDialogsFromPopstate() {
  return closeOpenBusFormDialogs({ syncHistory: false, abortFlow: true });
}

function closeBusFormDialogsForNavigation() {
  return closeOpenBusFormDialogs({ syncHistory: false, abortFlow: true });
}

function bindBusFormModalScrollLock() {
  if (busFormModalScrollLockBound) return;
  busFormModalScrollLockBound = true;
  for (const id of ["stop-name-dialog", "photo-label-dialog", "bus-status-dialog"]) {
    const dlg = document.querySelector(`#${id}`);
    dlg?.addEventListener("close", () => {
      syncBusFormModalScrollLock();
      syncBusFormDialogHistoryAfterClose(dlg.id);
    });
  }
}

let busStatusDialogBound = false;

function isBusStopInputDialogOpen() {
  return Boolean(
    document.querySelector("#stop-name-dialog")?.open ||
      document.querySelector("#photo-label-dialog")?.open
  );
}

/** 완료·오류는 팝업, 사진 처리 진행 문구만 상세 인라인 */
function shouldBusStatusUseModal(text) {
  if (!text) return false;
  if (text === "이름을 바꿨습니다.") return true;
  if (/…/.test(text) || /중입니다/.test(text)) return false;
  return true;
}

function shouldBusStatusShowInline(text) {
  if (!text || shouldBusStatusUseModal(text)) return false;
  if (isBusStopInputDialogOpen()) return false;
  return true;
}

function bindBusStatusDialog() {
  const dialog = document.querySelector("#bus-status-dialog");
  const okBtn = document.querySelector("#bus-status-dialog-ok");
  if (!dialog || !okBtn || busStatusDialogBound) return;
  busStatusDialogBound = true;
  okBtn.addEventListener("click", () => {
    if (!dialog.open) return;
    const onClosed = () => {
      dialog.removeEventListener("close", onClosed);
      if (!isBusFormDialogOpen()) syncBusFormModalScrollLock();
    };
    dialog.addEventListener("close", onClosed);
    dialog.close();
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    dialog.close();
  });
}

/** @param {string} message */
function showBusStatusModal(message) {
  const dialog = document.querySelector("#bus-status-dialog");
  const bodyEl = document.querySelector("#bus-status-dialog-body");
  const okBtn = document.querySelector("#bus-status-dialog-ok");
  if (!dialog || !bodyEl || !okBtn) return;
  bindBusStatusDialog();
  bodyEl.textContent = message;
  if (dialog.open) dialog.close();
  dialog.showModal();
  syncBusFormModalScrollLock();
  okBtn.focus();
}

function lockPageForPhotoViewer() {
  if (document.body.classList.contains("photo-viewer-lock")) return;
  photoViewerScrollLockY = captureBusPageScrollAnchor();
  document.body.classList.add("photo-viewer-lock");
  document.body.style.top = `-${photoViewerScrollLockY}px`;
}

function unlockPageForPhotoViewer() {
  if (!document.body.classList.contains("photo-viewer-lock")) return;
  busPageScrollAnchorY = photoViewerScrollLockY || busPageScrollAnchorY;
  document.body.classList.remove("photo-viewer-lock");
  clearBusPageScrollLockStyleIfIdle();
  reinforceBusPageScrollAnchor();
}

/** 상세 화면 사진 — 전체 화면 핀치·팬 (이 레이어만) */
function bindPhotoViewer() {
  const dialog = document.querySelector("#photo-viewer");
  const stage = document.querySelector("#photo-viewer-stage");
  const pan = document.querySelector("#photo-viewer-pan");
  const img = document.querySelector("#photo-viewer-img");
  const stopNameEl = document.querySelector("#photo-viewer-stop-name");
  const photoLabelEl = document.querySelector("#photo-viewer-photo-label");
  const btnClose = document.querySelector("#photo-viewer-close");
  const btnFit = document.querySelector("#photo-viewer-fit");
  const btnZoomIn = document.querySelector("#photo-viewer-zoom-in");
  const btnZoomOut = document.querySelector("#photo-viewer-zoom-out");
  if (!dialog || !stage || !pan || !img) return;

  /** 화면 맞춤 이후 추가 배율 (핀치·「더 크게」 공통) */
  const MAX_USER_ZOOM = 8;

  let fitScale = 1;
  let userZoom = 1;
  let tx = 0;
  let ty = 0;
  let pinchStartDist = 0;
  let pinchStartZoom = 1;
  let pinchStartTx = 0;
  let pinchStartTy = 0;
  let pinchFocusX = 0;
  let pinchFocusY = 0;
  let panPointerId = null;
  let panStartX = 0;
  let panStartY = 0;
  let panOriginTx = 0;
  let panOriginTy = 0;
  let panDidMove = false;

  function stageMetrics() {
    return { w: stage.clientWidth, h: stage.clientHeight };
  }

  function totalScale() {
    return fitScale * userZoom;
  }

  /** 배율 변경 시 (fx,fy) 화면 좌표 아래 같은 이미지 지점이 유지되도록 pan 보정 */
  function setUserZoomAtStagePoint(fx, fy, nextUserZoom) {
    const prevUserZoom = userZoom;
    const clamped = Math.min(MAX_USER_ZOOM, Math.max(1, nextUserZoom));
    if (clamped <= 1.01) {
      userZoom = 1;
      setZoomFit();
      return;
    }
    userZoom = clamped;
    const s0 = fitScale * prevUserZoom;
    const s1 = fitScale * userZoom;
    if (s0 > 0 && Math.abs(s1 - s0) > 1e-6) {
      const ratio = s1 / s0;
      tx = fx - (fx - tx) * ratio;
      ty = fy - (fy - ty) * ratio;
    }
    applyViewerTransform();
  }

  function clampPan() {
    const { w, h } = stageMetrics();
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const s = totalScale();
    const dw = iw * s;
    const dh = ih * s;
    const margin = 24;
    const minTx = Math.min(margin, w - dw - margin);
    const maxTx = Math.max(w - dw - margin, margin);
    const minTy = Math.min(margin, h - dh - margin);
    const maxTy = Math.max(h - dh - margin, margin);
    if (dw <= w) tx = (w - dw) / 2;
    else tx = Math.min(maxTx, Math.max(minTx, tx));
    if (dh <= h) ty = (h - dh) / 2;
    else ty = Math.min(maxTy, Math.max(minTy, ty));
  }

  function applyViewerTransform() {
    clampPan();
    const s = totalScale();
    pan.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    updateViewerZoomButtons();
  }

  function updateViewerZoomButtons() {
    const atFit = userZoom <= 1.01;
    const atMax = userZoom >= MAX_USER_ZOOM - 0.02;
    if (btnZoomOut) btnZoomOut.disabled = atFit;
    if (btnFit) btnFit.disabled = atFit;
    if (btnZoomIn) btnZoomIn.disabled = atMax;
  }

  function setZoomFit() {
    if (!img.naturalWidth) return;
    const { w, h } = stageMetrics();
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    fitScale = Math.min(w / iw, h / ih, 1);
    userZoom = 1;
    img.style.width = `${iw}px`;
    img.style.height = `${ih}px`;
    const s = totalScale();
    tx = (w - iw * s) / 2;
    ty = (h - ih * s) / 2;
    applyViewerTransform();
    stage.classList.toggle("photo-viewer-stage--pan", canPanImage());
  }

  function zoomInStep() {
    const { w, h } = stageMetrics();
    setUserZoomAtStagePoint(w / 2, h / 2, userZoom * 1.5);
    stage.classList.toggle("photo-viewer-stage--pan", canPanImage());
  }

  function zoomOutStep() {
    if (userZoom <= 1.01) {
      setZoomFit();
      return;
    }
    const { w, h } = stageMetrics();
    setUserZoomAtStagePoint(w / 2, h / 2, userZoom / 1.35);
    stage.classList.toggle("photo-viewer-stage--pan", canPanImage());
  }

  function canPanImage() {
    if (userZoom > 1.01) return true;
    const { w, h } = stageMetrics();
    const s = totalScale();
    const dw = img.naturalWidth * s;
    const dh = img.naturalHeight * s;
    return dw > w + 2 || dh > h + 2;
  }

  function touchDistance(touches) {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.hypot(dx, dy);
  }

  function layoutAfterViewerOpen() {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!dialog.open) return;
        setZoomFit();
      });
    });
  }

  function openPhotoViewer(photoOverride) {
    const stop = getActiveStop();
    const photo = photoOverride || getActivePhoto(stop);
    if (!stop || !photo?.photoThumb) return;
    const photos = getStopPhotos(stop);
    const index = Math.max(
      0,
      photos.findIndex((p) => p.id === photo.id)
    );
    const hasLabel = photoHasCustomLabel(photo);
    const label = hasLabel ? displayPhotoLabel(photo, index) : "버스 번호·애칭 적기";
    if (stopNameEl) {
      stopNameEl.textContent = label;
      stopNameEl.classList.toggle("is-placeholder", !hasLabel);
    }
    if (photoLabelEl) {
      photoLabelEl.textContent = "";
      photoLabelEl.hidden = true;
    }
    img.alt = `${stop.name} ${label} 시간표`;
    const src = photo.photoThumb;
    const onReady = () => {
      lockPageForPhotoViewer();
      if (typeof dialog.showModal === "function") dialog.showModal();
      pushPhotoViewerHistoryEntry();
      layoutAfterViewerOpen();
    };
    img.onload = () => onReady();
    if (img.src !== src) {
      img.src = src;
    } else if (img.complete && img.naturalWidth > 0) {
      onReady();
    } else {
      img.src = src;
    }
  }

  function closePhotoViewer() {
    const savedScrollY = captureBusPageScrollAnchor();
    const syncHistory = photoViewerHistoryPushed;
    if (syncHistory) photoViewerHistoryPushed = false;
    dialog.close();
    if (syncHistory) {
      popPhotoViewerHistoryEntry(savedScrollY);
    } else {
      reinforceBusPageScrollAnchor();
    }
  }

  const blockNativeImageDrag = (e) => {
    e.preventDefault();
  };
  dialog.addEventListener("dragstart", blockNativeImageDrag);
  stage.addEventListener("dragstart", blockNativeImageDrag);
  pan.addEventListener("dragstart", blockNativeImageDrag);
  img.addEventListener("dragstart", blockNativeImageDrag);
  dialog.addEventListener("selectstart", blockNativeImageDrag);

  window.busAppOpenPhotoViewer = (photo) => openPhotoViewer(photo);

  btnClose?.addEventListener("click", closePhotoViewer);
  btnFit?.addEventListener("click", setZoomFit);
  btnZoomIn?.addEventListener("click", zoomInStep);
  btnZoomOut?.addEventListener("click", zoomOutStep);

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closePhotoViewer();
  });

  dialog.addEventListener("close", () => {
    img.onload = null;
    unlockPageForPhotoViewer();
    userZoom = 1;
    panPointerId = null;
  });

  let lastTap = 0;
  stage.addEventListener("click", (e) => {
    if (panDidMove) return;
    if (e.target !== stage && e.target !== pan && e.target !== img) return;
    const now = Date.now();
    if (now - lastTap < 320) {
      if (userZoom > 1.05) setZoomFit();
      else zoomInStep();
    }
    lastTap = now;
  });

  stage.addEventListener(
    "pointerdown",
    (e) => {
      if (!dialog.open) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (!canPanImage()) return;
      e.preventDefault();
      panPointerId = e.pointerId;
      panStartX = e.clientX;
      panStartY = e.clientY;
      panOriginTx = tx;
      panOriginTy = ty;
      panDidMove = false;
      stage.setPointerCapture(e.pointerId);
    },
    { capture: true }
  );

  stage.addEventListener(
    "pointermove",
    (e) => {
      if (!dialog.open || panPointerId !== e.pointerId) return;
      if (!canPanImage()) return;
      const dx = e.clientX - panStartX;
      const dy = e.clientY - panStartY;
      if (Math.abs(dx) + Math.abs(dy) > 4) panDidMove = true;
      tx = panOriginTx + dx;
      ty = panOriginTy + dy;
      applyViewerTransform();
      e.preventDefault();
    },
    { capture: true }
  );

  const endPanPointer = (e) => {
    if (panPointerId !== e.pointerId) return;
    panPointerId = null;
    try {
      stage.releasePointerCapture(e.pointerId);
    } catch {
    }
    window.setTimeout(() => {
      panDidMove = false;
    }, 0);
  };
  stage.addEventListener("pointerup", endPanPointer);
  stage.addEventListener("pointercancel", endPanPointer);

  stage.addEventListener(
    "touchstart",
    (e) => {
      if (!dialog.open) return;
      if (e.touches.length === 2) {
        pinchStartDist = touchDistance(e.touches);
        pinchStartZoom = userZoom;
        pinchStartTx = tx;
        pinchStartTy = ty;
        const rect = stage.getBoundingClientRect();
        pinchFocusX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
        pinchFocusY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
        panPointerId = null;
      }
    },
    { passive: true }
  );

  stage.addEventListener(
    "touchmove",
    (e) => {
      if (!dialog.open) return;
      if (e.touches.length !== 2) return;
      e.preventDefault();
      const dist = touchDistance(e.touches);
      if (pinchStartDist > 0) {
        const ratio = dist / pinchStartDist;
        const nextZoom = pinchStartZoom * ratio;
        if (nextZoom <= 1.01) {
          userZoom = 1;
          setZoomFit();
        } else {
          const clamped = Math.min(MAX_USER_ZOOM, nextZoom);
          const s0 = fitScale * pinchStartZoom;
          const s1 = fitScale * clamped;
          userZoom = clamped;
          if (s0 > 0 && Math.abs(s1 - s0) > 1e-6) {
            const scaleRatio = s1 / s0;
            tx = pinchFocusX - (pinchFocusX - pinchStartTx) * scaleRatio;
            ty = pinchFocusY - (pinchFocusY - pinchStartTy) * scaleRatio;
          }
          applyViewerTransform();
        }
        stage.classList.toggle("photo-viewer-stage--pan", canPanImage());
      }
    },
    { passive: false }
  );

  stage.addEventListener("touchend", () => {
    if (pinchStartDist > 0) pinchStartDist = 0;
  });

  stage.addEventListener(
    "wheel",
    (e) => {
      if (!dialog.open) return;
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const fx = e.clientX - rect.left;
      const fy = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * 0.0025);
      setUserZoomAtStagePoint(fx, fy, userZoom * factor);
      stage.classList.toggle("photo-viewer-stage--pan", canPanImage());
    },
    { passive: false }
  );

  const blockPageGesture = (e) => {
    if (!document.body.classList.contains("bus-app")) return;
    e.preventDefault();
  };

  ["gesturestart", "gesturechange", "gestureend"].forEach((type) => {
    document.addEventListener(type, blockPageGesture, { passive: false });
  });

  window.addEventListener("resize", () => {
    if (!dialog.open) return;
    setZoomFit();
  });
}

function newStopId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `stop-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function getStopPhotos(stop) {
  return window.BusStopPhotos?.getStopPhotos(stop) || [];
}

function normalizeStopPhotos(stop) {
  if (window.BusStopPhotos?.normalizeStopPhotos) {
    return window.BusStopPhotos.normalizeStopPhotos(stop);
  }
  return stop;
}

function maxPhotosPerStop() {
  return window.BusStopPhotos?.MAX_PHOTOS_PER_STOP ?? 12;
}

function getActivePhoto(stop) {
  const photos = getStopPhotos(stop);
  if (!photos.length) return null;
  if (activePhotoId) {
    const hit = photos.find((p) => p.id === activePhotoId);
    if (hit) return hit;
  }
  return photos[photos.length - 1];
}

function getStopCoverThumb(stop) {
  const photos = getStopPhotos(stop);
  const p = photos[photos.length - 1] || photos[0];
  return p?.photoThumb || (typeof stop.photoThumb === "string" ? stop.photoThumb : "");
}

function photoFromDraft(draft, label) {
  return {
    id: newStopId(),
    photoThumb: draft.photoThumb,
    label: typeof label === "string" ? label.trim() : "",
    ocrText: "",
    sections: [],
    updatedAt: new Date().toISOString(),
  };
}

function displayPhotoLabel(photo, index) {
  if (window.BusStopPhotos?.displayPhotoLabel) {
    return window.BusStopPhotos.displayPhotoLabel(photo, index);
  }
  const t = typeof photo?.label === "string" ? photo.label.trim() : "";
  return t || `사진 ${index + 1}`;
}

/** @param {string} currentLabel */
function openPhotoLabelDialog(currentLabel) {
  const dialog = document.querySelector("#photo-label-dialog");
  const input = document.querySelector("#photo-label-input");
  const help = document.querySelector("#photo-label-dialog-help");
  if (!dialog || !input) return;
  if (help) {
    help.textContent =
      "버스 번호나 평일·주말처럼, 이 시간표 사진만 구분할 이름을 적어 주세요.";
  }
  input.value = currentLabel || "";
  clearDetailInlineBusStatus();
  dialog.showModal();
  syncBusFormModalScrollLock();
  pushBusFormDialogHistoryEntry();
  input.focus();
}

/**
 * @param {"new-stop" | "stop-rename"} mode
 * @param {{ stopName?: string }} values
 */
function openNameDialog(mode, values) {
  const dialog = document.querySelector("#stop-name-dialog");
  const title = document.querySelector("#stop-name-title");
  const help = document.querySelector("#stop-name-dialog-help");
  const stopInput = document.querySelector("#stop-name-input");
  if (!dialog || !stopInput) return;

  const v = values || {};
  if (title) title.textContent = "정류장 이름";
  if (help) {
    help.textContent =
      mode === "new-stop"
        ? "먼저 정류장 이름을 적습니다. 그다음 사진 애칭(버스 번호 등)을 적습니다."
        : "공식 이름이 아니어도 됩니다. 기억하기 쉬운 이름을 적어 주세요.";
  }
  stopInput.setAttribute("required", "");
  stopInput.value = v.stopName || "";
  clearDetailInlineBusStatus();
  dialog.showModal();
  syncBusFormModalScrollLock();
  pushBusFormDialogHistoryEntry();
  stopInput.focus();
}

function applyLoadedBusSnapshot(data) {
  if (!data || !Array.isArray(data.stops)) {
    busStops = [];
    return;
  }
  lastStateUpdatedAt =
    typeof data.stateUpdatedAt === "string" && data.stateUpdatedAt ? data.stateUpdatedAt : null;
  busStops = data.stops
    .filter((s) => {
      if (!s || typeof s.name !== "string") return false;
      return Boolean(getStopPhotos(s).length || typeof s.photoThumb === "string");
    })
    .map((s) => {
      const stop = {
        id: String(s.id || newStopId()),
        name: s.name,
        photoThumb: typeof s.photoThumb === "string" ? s.photoThumb : "",
        ocrText: typeof s.ocrText === "string" ? s.ocrText : "",
        sections: Array.isArray(s.sections) ? s.sections : [],
        photos: Array.isArray(s.photos) ? s.photos : [],
        updatedAt: s.updatedAt || new Date().toISOString(),
      };
      return normalizeStopPhotos(stop);
    });
}

async function loadBusStateAsync() {
  const data = await window.BusLocalStore.read();
  if (data && Array.isArray(data.stops)) {
    applyLoadedBusSnapshot(data);
    return;
  }
  migrateLegacyBusStorage();
  if (busStops.length) {
    await persistBusStateToStore();
  }
}

/** IndexedDB 미지원 환경 fallback */
function loadBusState() {
  try {
    const raw = localStorage.getItem(BUS_STORAGE_KEY);
    if (!raw) {
      migrateLegacyBusStorage();
      return;
    }
    applyLoadedBusSnapshot(JSON.parse(raw));
  } catch {
    busStops = [];
  }
}

function migrateLegacyBusStorage() {
  try {
    const raw = localStorage.getItem("bus-timetable-v1");
    if (!raw) return;
    const data = JSON.parse(raw);
    if (typeof data.photoThumb !== "string") return;
    busStops = [
      normalizeStopPhotos({
        id: newStopId(),
        name: "저장된 시간표",
        photos: [
          {
            id: newStopId(),
            photoThumb: data.photoThumb,
            ocrText: "",
            sections: [],
            updatedAt: new Date().toISOString(),
          },
        ],
        updatedAt: new Date().toISOString(),
      }),
    ];
    void persistBusStateToStore();
    localStorage.removeItem("bus-timetable-v1");
  } catch {
  }
}

function readPersistedStateUpdatedAt() {
  if (lastStateUpdatedAt) return lastStateUpdatedAt;
  try {
    const raw = localStorage.getItem(BUS_STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    return typeof data.stateUpdatedAt === "string" && data.stateUpdatedAt
      ? data.stateUpdatedAt
      : null;
  } catch {
    return null;
  }
}

function computeNextStateUpdatedAt(opts = {}) {
  const signedIn =
    typeof window.busAppIsCloudSignedIn === "function" && window.busAppIsCloudSignedIn();
  if (signedIn) return new Date().toISOString();
  if (opts.listOrderChanged) return new Date().toISOString();
  return readPersistedStateUpdatedAt() || new Date().toISOString();
}

function buildBusSnapshotPayload(stateUpdatedAt) {
  return { version: 4, stops: busStops, stateUpdatedAt };
}

async function writeBusSnapshotPayload(payload) {
  if (window.BusLocalStore) {
    await window.BusLocalStore.write(payload);
    return;
  }
  try {
    localStorage.setItem(BUS_STORAGE_KEY, JSON.stringify(payload));
  } catch (error) {
    throw error;
  }
}

/**
 * @param {{ listOrderChanged?: boolean }} [opts]
 */
async function persistBusStateToStore(opts = {}) {
  const stateUpdatedAt = computeNextStateUpdatedAt(opts);
  lastStateUpdatedAt = stateUpdatedAt;
  const payload = buildBusSnapshotPayload(stateUpdatedAt);
  try {
    await writeBusSnapshotPayload(payload);
    if (!window.__busCloudSyncApplying) {
      window.dispatchEvent(new CustomEvent("bus-local-state-saved"));
    }
    return true;
  } catch (error) {
    console.error(error);
    setBusStatus(
      "기기에 저장하지 못했습니다. 저장 공간을 확인하거나 정류장·사진을 줄인 뒤 다시 시도해 주세요."
    );
    return false;
  }
}

/**
 * @param {{ listOrderChanged?: boolean }} [opts]
 */
function saveBusState(opts = {}) {
  const run = () => persistBusStateToStore(opts);
  persistBusStateQueue = (persistBusStateQueue || Promise.resolve()).then(run);
  persistBusStateQueue.catch((error) => console.error(error));
  return true;
}

function clearDetailInlineBusStatus() {
  const el = document.querySelector("#view-detail #bus-status");
  if (el) el.textContent = "";
}

function ensureActiveStopDetailView() {
  if (!activeStopId || linkViewStop) return;
  const stop = busStops.find((s) => s.id === activeStopId);
  if (!stop) return;
  const detail = document.querySelector("#view-detail");
  if (detail?.hasAttribute("hidden")) {
    renderStopDetail(activeStopId, { skipRoute: true });
  }
}

function setBusStatus(message) {
  const text = message || "";
  const useModal = shouldBusStatusUseModal(text);
  const showInline = shouldBusStatusShowInline(text);
  if (useModal) {
    for (const id of ["photo-label-dialog", "stop-name-dialog"]) {
      const dlg = document.querySelector(`#${id}`);
      if (dlg?.open) dlg.close();
    }
    syncBusFormModalScrollLock();
  }
  const statusDialog = document.querySelector("#bus-status-dialog");

  const detailStatus = document.querySelector("#view-detail #bus-status");
  if (detailStatus) detailStatus.textContent = showInline ? text : "";

  if (!text) {
    if (statusDialog?.open) statusDialog.close();
    syncBusFormModalScrollLock();
    return;
  }

  if (useModal) {
    showBusStatusModal(text);
    return;
  }

  if (!showInline) {
    if (statusDialog?.open) statusDialog.close();
    syncBusFormModalScrollLock();
    return;
  }

  if (statusDialog?.open) statusDialog.close();
  syncBusFormModalScrollLock();
}


async function handleBusPhoto(input) {
  const file = input?.files?.[0];
  if (!file) return;
  photoPipelineBusy = true;

  setBusStatus("사진을 읽는 중입니다…");
  await new Promise((resolve) => requestAnimationFrame(() => resolve()));

  try {
    const maxW = effectivePhotoMaxWidth();
    const thumb = await compressImageFile(file, maxW, (phase) => {
      if (phase === "enhance") {
        setBusStatus("밝기·선명도를 자동 보정하는 중입니다…");
      } else if (phase === "encode") {
        setBusStatus("보정한 사진을 저장하는 중입니다…");
      }
    });

    pendingStopDraft = { photoThumb: thumb };

    if (pendingStopAction === "add-photo" && replaceStopId) {
      const stop = busStops.find((s) => s.id === replaceStopId);
      if (!stop) return;
      if (getStopPhotos(stop).length >= maxPhotosPerStop()) {
        setBusStatus(`한 정류장에는 사진 ${maxPhotosPerStop()}장까지 넣을 수 있습니다.`);
        pendingStopDraft = null;
        pendingStopAction = null;
        replaceStopId = null;
        return;
      }
      pendingStopAction = "photo-label";
      openPhotoLabelDialog("");
      return;
    }

    if (
      (pendingStopAction === "replace-photo" || pendingStopAction === "replace") &&
      replaceStopId
    ) {
      const stop = busStops.find((s) => s.id === replaceStopId);
      if (!stop) return;
      const photos = getStopPhotos(stop);
      if (!Array.isArray(stop.photos) || !stop.photos.length) {
        stop.photos = [...photos];
      }
      const targetId = replacePhotoId || activePhotoId || photos[photos.length - 1]?.id;
      const old = photos.find((p) => p.id === targetId);
      const photo = photoFromDraft(pendingStopDraft, old?.label || "");
      if (old) photo.id = old.id;
      const idx = stop.photos.findIndex((p) => p.id === targetId);
      if (idx >= 0) stop.photos[idx] = photo;
      else stop.photos.push(photo);
      stop.updatedAt = new Date().toISOString();
      normalizeStopPhotos(stop);
      activeStopId = stop.id;
      activePhotoId = photo.id;
      saveBusState();
      renderStopDetail(stop.id);
      renderStopList();
      setBusStatus("사진을 바꿨습니다.");
      pendingStopDraft = null;
      pendingStopAction = null;
      replaceStopId = null;
      replacePhotoId = null;
      return;
    }

    pendingStopAction = pendingStopAction || "new";
    openNameDialog("new-stop", { stopName: "" });
  } catch (error) {
    console.error(error);
    const hint =
      error?.name === "QuotaExceededError"
        ? "저장 공간이 부족합니다. 다른 정류장 사진을 줄이거나 앱 데이터를 비운 뒤 다시 시도해 주세요."
        : "사진 처리에 실패했습니다. 다른 사진으로 다시 시도해 주세요.";
    setBusStatus(hint);
    pendingStopDraft = null;
    pendingStopAction = null;
    replaceStopId = null;
    replacePhotoId = null;
  } finally {
    if (input) input.value = "";
    photoPipelineBusy = false;
  }
}

function createStopFromDraft(draft, name, photoLabel) {
  const photo = photoFromDraft(draft, photoLabel);
  return normalizeStopPhotos({
    id: newStopId(),
    name,
    photos: [photo],
    updatedAt: new Date().toISOString(),
  });
}

function getActiveStop() {
  if (linkViewStop) return linkViewStop;
  return busStops.find((s) => s.id === activeStopId) || null;
}

function isBusLinkShareView() {
  if (linkViewStop) return true;
  const route =
    typeof window.busRoutes?.parse === "function" ? window.busRoutes.parse() : null;
  return route?.view === "link";
}

function syncDetailReadOnly(readOnly) {
  document.body.classList.toggle("bus-link-share-page", readOnly);
  const detail = document.querySelector("#view-detail");
  if (detail) detail.classList.toggle("detail-readonly", readOnly);
  const actions = document.querySelector("#detail-actions");
  if (actions) actions.hidden = readOnly;
  const backBtn = document.querySelector("#btn-back-list");
  if (backBtn) backBtn.hidden = readOnly;
}

const DETAIL_TILE_SVG = {
  pencil:
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  expand:
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
  trash:
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6M14 11v6"/></svg>',
  camera:
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>',
};

/**
 * @param {string} labelHtml
 * @param {{ icon?: keyof typeof DETAIL_TILE_SVG, danger?: boolean, accent?: boolean, className?: string, onClick?: () => void }} opts
 */
function createDetailTileButton(labelHtml, opts = {}) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "detail-tile-btn";
  if (opts.className) btn.classList.add(opts.className);
  if (opts.danger) btn.classList.add("detail-tile-btn--danger");
  if (opts.accent) btn.classList.add("detail-tile-btn--accent");
  const icon = document.createElement("span");
  icon.className = "detail-tile-icon";
  icon.setAttribute("aria-hidden", "true");
  if (opts.icon && DETAIL_TILE_SVG[opts.icon]) {
    icon.innerHTML = DETAIL_TILE_SVG[opts.icon];
  }
  const label = document.createElement("span");
  label.className = "detail-tile-label";
  label.innerHTML = labelHtml;
  btn.append(icon, label);
  if (opts.onClick) btn.addEventListener("click", opts.onClick);
  return btn;
}

function beginReplacePhoto(stop, photoId) {
  if (!stop || !photoId) return;
  pendingStopAction = "replace-photo";
  replaceStopId = stop.id;
  replacePhotoId = photoId;
  activePhotoId = photoId;
  const useCamera = window.confirm("확인 = 카메라로 찍기\n취소 = 앨범에서 고르기");
  const input = document.querySelector(useCamera ? "#file-camera" : "#file-album");
  if (input) input.value = "";
  input?.click();
}

function deletePhotoFromStop(stop, photoId) {
  if (!stop || !photoId) return;
  const photos = getStopPhotos(stop);
  const photo = photos.find((p) => p.id === photoId);
  if (!photo) return;

  if (photos.length <= 1) {
    if (!window.confirm(`"${stop.name}" 정류장의 마지막 사진입니다. 정류장 전체를 삭제할까요?`)) {
      return;
    }
    busStops = busStops.filter((s) => s.id !== stop.id);
    activeStopId = null;
    activePhotoId = null;
    saveBusState();
    showListView({ replaceRoute: true });
    renderStopList();
    setBusStatus("정류장을 삭제했습니다.");
    return;
  }

  const label = displayPhotoLabel(photo, photos.findIndex((p) => p.id === photo.id));
  if (!window.confirm(`"${label}" 사진만 삭제할까요?`)) return;
  stop.photos = photos.filter((p) => p.id !== photoId);
  stop.updatedAt = new Date().toISOString();
  normalizeStopPhotos(stop);
  activePhotoId = getStopPhotos(stop).at(-1)?.id || null;
  saveBusState();
  renderStopDetail(stop.id);
  renderStopList();
  setBusStatus("사진을 삭제했습니다.");
}

function photoHasCustomLabel(photo) {
  return Boolean(typeof photo?.label === "string" && photo.label.trim());
}

function collapseListPanelDetails() {
  document.querySelectorAll("#view-list details[open]").forEach((el) => {
    el.open = false;
  });
}

function collapseDetailPanelDetails() {
  const stopManage = document.querySelector("#detail-stop-manage");
  if (stopManage) stopManage.open = false;
}

function busRouteHistoryState(route) {
  if (!route || route.view === "list") return { view: "list" };
  if (route.view === "link" && route.token) {
    return { view: "link", token: String(route.token) };
  }
  if (route.view === "stop" && route.id) {
    return {
      view: "stop",
      id: String(route.id),
      linkToken: String(route.linkToken || ""),
    };
  }
  if (route.view === "share") return { view: "share" };
  return { view: "list" };
}

function commitBusRoute(route, { replace = false } = {}) {
  if (!busRouteSync || !window.busRoutes?.path) return;
  const path = window.busRoutes.path(route);
  const current =
    typeof window.busRoutes.locationRouteKey === "function"
      ? window.busRoutes.locationRouteKey()
      : `${location.pathname}${location.search}`;
  if (!replace && current === path) return;
  if (
    replace &&
    current === path &&
    !(window.busRoutes.usesLegacyHash && window.busRoutes.usesLegacyHash())
  ) {
    return;
  }
  const state = busRouteHistoryState(route);
  try {
    if (replace) {
      history.replaceState({ busRoute: state }, "", path);
    } else {
      history.pushState({ busRoute: state }, "", path);
    }
  } catch (err) {
    console.error(err);
  }
}

function pushPhotoViewerHistoryEntry() {
  if (photoViewerHistoryPushed) return;
  try {
    const route =
      typeof window.busRoutes?.parse === "function" ? window.busRoutes.parse() : { view: "list" };
    const base = history.state && typeof history.state === "object" ? history.state : {};
    history.pushState(
      { ...base, busPhotoViewer: true, busRoute: busRouteHistoryState(route) },
      "",
      location.href
    );
    photoViewerHistoryPushed = true;
  } catch (err) {
    console.error(err);
  }
}

/** UI로 사진 크게보기 pushState 한 단계 되돌림 */
function popPhotoViewerHistoryEntry(savedScrollY) {
  const y = Number.isFinite(savedScrollY) ? savedScrollY : captureBusPageScrollAnchor();
  busPageScrollAnchorY = y;
  photoViewerScrollLockY = y;
  busRouteSync = false;
  try {
    history.back();
  } catch (err) {
    console.error(err);
  }
  busRouteSync = true;
  reinforceBusPageScrollAnchor();
}

/** UI로 팝업을 닫을 때 pushState 한 단계만 되돌림 (뒤로가기는 popstate에서 별도 처리) */
function popBusFormDialogHistoryEntry() {
  const savedScrollY = busFormModalScrollLockY || captureBusPageScrollAnchor();
  busPageScrollAnchorY = savedScrollY;
  busRouteSync = false;
  try {
    history.back();
  } catch (err) {
    console.error(err);
  }
  busRouteSync = true;
  reinforceBusPageScrollAnchor();
}

function getActiveLinkShareToken() {
  if (activeLinkShareToken) return activeLinkShareToken;
  const route = typeof window.busRoutes?.parse === "function" ? window.busRoutes.parse() : null;
  if (route?.view === "link" && route.token) return String(route.token);
  return "";
}

function isBusDetailAlreadyActive(route) {
  const detail = document.querySelector("#view-detail");
  if (!detail || detail.hasAttribute("hidden")) return false;
  if (linkViewStop) {
    if (route?.view === "link") return true;
    if (route?.view === "list" && getActiveLinkShareToken()) return true;
  }
  if (route?.view === "stop" && route.id) {
    return activeStopId === route.id;
  }
  return false;
}

function closePhotoViewerIfOpen() {
  const dialog = document.querySelector("#photo-viewer");
  if (!dialog?.open) return;
  const savedScrollY = captureBusPageScrollAnchor();
  if (photoViewerHistoryPushed) {
    photoViewerHistoryPushed = false;
    dialog.close();
    popPhotoViewerHistoryEntry(savedScrollY);
    return;
  }
  dialog.close();
  reinforceBusPageScrollAnchor();
}

function bindBusHistory() {
  window.addEventListener("popstate", () => {
    const viewerDialog = document.querySelector("#photo-viewer");
    if (viewerDialog?.open) {
      photoViewerHistoryPushed = false;
      const savedScrollY = captureBusPageScrollAnchor();
      viewerDialog.close();
      reinforceBusPageScrollAnchor();
      busRouteSync = true;
      return;
    }
    if (closeBusFormDialogsFromPopstate()) {
      busRouteSync = true;
      return;
    }
    busRouteSync = false;
    const route =
      typeof window.busRoutes?.parse === "function" ? window.busRoutes.parse() : { view: "list" };
    if (isBusDetailAlreadyActive(route)) {
      if (linkViewStop && route.view === "list") {
        const token = getActiveLinkShareToken();
        if (token) {
          busRouteSync = false;
          commitBusRoute({ view: "link", token }, { replace: true });
          busRouteSync = true;
        }
      }
      busRouteSync = true;
      return;
    }
    navigateBusRoute(route, { skipRoute: true });
    busRouteSync = true;
  });
}

function goBackOrList() {
  const viewerDialog = document.querySelector("#photo-viewer");
  if (viewerDialog?.open) {
    photoViewerHistoryPushed = false;
    viewerDialog.close();
    reinforceBusPageScrollAnchor();
  }
  if (closeBusFormDialogsForNavigation()) return;
  activeStopId = null;
  activePhotoId = null;
  linkViewStop = null;
  activeLinkShareToken = null;
  showListView({ replaceRoute: true });
  setBusStatus("");
}

function navigateBusRoute(route, { skipRoute = false, preserveScroll = false } = {}) {
  closePhotoViewerIfOpen();
  closeBusFormDialogsForNavigation();
  if (!route || route.view === "list") {
    activeStopId = null;
    activePhotoId = null;
    linkViewStop = null;
    activeLinkShareToken = null;
    showListView({ skipRoute, replaceRoute: true });
    return;
  }
  if (route.view === "link" && route.token) {
    showLinkLoadingView();
    openStopFromLinkToken(route.token, { skipRoute });
    return;
  }
  if (route.view === "share") {
    showAppShareView({ skipRoute });
    return;
  }
  if (route.view === "stop" && route.id) {
    const stop = busStops.find((s) => s.id === route.id);
    if (stop) {
      activeStopId = stop.id;
      linkViewStop = null;
      activeLinkShareToken = null;
      renderStopDetail(stop.id, { skipRoute, preserveScroll });
      return;
    }
    if (route.linkToken) {
      openStopFromLinkToken(route.linkToken, { skipRoute });
      return;
    }
    const legacyName = route.params?.get("n") || "";
    activeStopId = null;
    activePhotoId = null;
    busRouteSync = false;
    try {
      commitBusRoute({ view: "list" }, { replace: true });
    } finally {
      busRouteSync = true;
    }
    showListView({ skipRoute: true, replaceRoute: true });
    if (legacyName) {
      setBusStatus(
        `「${legacyName}」은 예전 링크입니다. 보낸 분에게 「정류장 링크 공유」로 새 링크를 받아 주세요.`
      );
    } else {
      setBusStatus("이 정류장은 목록에 없습니다.");
    }
  }
}

const BUS_LINK_TOKEN_CACHE_KEY = "bus-link-token-by-stop-v1";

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
    /** @type {ReturnType<typeof getStopPhotos>} */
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

function showLinkLoadingView(message) {
  setAppTitleVisible(false);
  document.body.classList.add("bus-link-loading");
  document.querySelector("#view-list")?.setAttribute("hidden", "");
  document.querySelector("#view-detail")?.setAttribute("hidden", "");
  document.querySelector("#view-app-share")?.setAttribute("hidden", "");
  const panel = document.querySelector("#view-link-loading");
  const text = document.querySelector(".view-link-loading-text");
  if (text) text.textContent = message || "정류장 준비 중…";
  panel?.removeAttribute("hidden");
}

function hideLinkLoadingView() {
  document.body.classList.remove("bus-link-loading");
  document.querySelector("#view-link-loading")?.setAttribute("hidden", "");
}

async function openStopFromLinkToken(token, { skipRoute = false } = {}) {
  if (!token) {
    hideLinkLoadingView();
    showListView({ replaceRoute: true });
    return;
  }
  showLinkLoadingView();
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
    linkViewStop = { ...data.stop, _linkView: true };
    activeLinkShareToken = String(token);
    activeStopId = null;
    activePhotoId = null;
    hideLinkLoadingView();
    renderStopDetailForStop(linkViewStop, { skipRoute, linkToken: token });
    setBusStatus("");
  } catch (err) {
    hideLinkLoadingView();
    linkViewStop = null;
    activeLinkShareToken = null;
    setBusStatus(
      err instanceof Error && err.message.includes("서버")
        ? err.message
        : "링크가 만료되었거나 찾을 수 없습니다."
    );
    showListView({ skipRoute, replaceRoute: true });
  }
}

let linkShareBusyActive = false;

/** @param {string} message */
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

/** @param {{ url: string, caption: string }} opts */
async function invokeNativeShareSheet(opts) {
  const { url, caption } = opts;
  if (isIosTouchDevice()) {
    await navigator.share({ url, title: caption });
    return;
  }
  await navigator.share({ title: caption, text: caption, url });
}

async function shareActiveStopLink() {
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
  const url = window.busRoutes.buildLinkUrl(token, getAppPublicShareUrl());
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

function setAppTitleVisible(visible) {
  document.body.classList.toggle("bus-hide-app-title", !visible);
  const lede = document.querySelector("#app-lede");
  if (!lede) return;
  if (!visible) lede.hidden = true;
  else updateHomeIntroChrome();
}

/** 목록·상세는 같은 document 스크롤 — 화면 전환 시 맨 위로 */
function scrollBusMainToTop() {
  if (
    document.body.classList.contains("bus-modal-scroll-lock") ||
    document.body.classList.contains("photo-viewer-lock")
  ) {
    return;
  }
  window.scrollTo(0, 0);
}

function showListView(opts = {}) {
  const detail = document.querySelector("#view-detail");
  const share = document.querySelector("#view-app-share");
  const fromSubView =
    Boolean(detail && !detail.hasAttribute("hidden")) ||
    Boolean(share && !share.hasAttribute("hidden"));

  linkViewStop = null;
  activeLinkShareToken = null;
  syncDetailReadOnly(false);
  activeStopId = null;
  activePhotoId = null;
  collapseDetailPanelDetails();
  setAppTitleVisible(true);
  document.querySelector("#view-list")?.removeAttribute("hidden");
  document.querySelector("#view-detail")?.setAttribute("hidden", "");
  document.querySelector("#view-app-share")?.setAttribute("hidden", "");
  renderStopList();
  syncHomeIntroForCurrentView();
  if (!opts.skipRoute) {
    commitBusRoute({ view: "list" }, { replace: Boolean(opts.replaceRoute) });
  }
  if (fromSubView) scrollBusMainToTop();
}

function showDetailView(opts = {}) {
  const list = document.querySelector("#view-list");
  const enteringFromList = Boolean(list && !list.hasAttribute("hidden"));

  collapseListPanelDetails();
  setAppTitleVisible(false);
  document.querySelector("#view-list")?.setAttribute("hidden", "");
  document.querySelector("#view-app-share")?.setAttribute("hidden", "");
  document.querySelector("#view-detail")?.removeAttribute("hidden");
  syncHomeIntroForCurrentView();
  if (enteringFromList && !opts.preserveScroll) scrollBusMainToTop();
}

function getAppPublicShareUrl() {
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

async function shareAppPublicLink() {
  const url = getAppPublicShareUrl();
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

function renderAppSharePage() {
  const url = getAppPublicShareUrl();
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

function showAppShareView(opts = {}) {
  collapseListPanelDetails();
  setAppTitleVisible(false);
  document.querySelector("#view-list")?.setAttribute("hidden", "");
  document.querySelector("#view-detail")?.setAttribute("hidden", "");
  document.querySelector("#view-app-share")?.removeAttribute("hidden");
  syncHomeIntroForCurrentView();
  renderAppSharePage();
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (!opts.skipRoute) {
    commitBusRoute({ view: "share" });
  }
}

function bindAppShareUi() {
  document.querySelector("#app-share-btn")?.addEventListener("click", () => {
    showAppShareView();
  });
  document.querySelector("#app-share-url-btn")?.addEventListener("click", () => {
    shareAppPublicLink().catch(() => {});
  });
  document.querySelector("#btn-back-from-app-share")?.addEventListener("click", () => {
    goBackOrList();
  });
}

function updateHomeIntroChrome() {
  const lede = document.querySelector("#app-lede");
  const hasStops = busStops.length > 0;
  if (lede) lede.hidden = hasStops;
}

/** 목록(메인)만 상단 안내 박스 노출 — 뷰·공유 등 서브화면에서는 숨김 */
function syncHomeIntroForCurrentView() {
  const list = document.querySelector("#view-list");
  const onHomeList = list && !list.hasAttribute("hidden");
  const lede = document.querySelector("#app-lede");
  if (!onHomeList) {
    if (lede) lede.hidden = true;
    return;
  }
  updateHomeIntroChrome();
}

function notifyBusStopsChanged() {
  try {
    window.dispatchEvent(
      new CustomEvent("bus-stops-changed", { detail: { count: busStops.length } })
    );
  } catch {
    /* ignore */
  }
}

function shiftStopOrder(stopId, delta) {
  const from = busStops.findIndex((s) => s.id === stopId);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= busStops.length) return;
  const next = [...busStops];
  [next[from], next[to]] = [next[to], next[from]];
  busStops = next;
  saveBusState({ listOrderChanged: true });
  renderStopList();
}

function renderStopList() {
  const list = document.querySelector("#stop-list");
  const empty = document.querySelector("#stop-list-empty");
  if (!list || !empty) return;

  list.replaceChildren();
  if (!busStops.length) {
    empty.hidden = false;
    updateHomeIntroChrome();
    notifyBusStopsChanged();
    return;
  }
  empty.hidden = true;

  const showOrder = busStops.length > 1;
  const lastIndex = busStops.length - 1;

  busStops.forEach((stop, index) => {
    const li = document.createElement("li");
    li.className = "stop-list-item";
    li.dataset.stopId = stop.id;

    const card = document.createElement("div");
    card.className = "stop-list-card";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "stop-card";
    btn.dataset.stopId = stop.id;

    const row = document.createElement("span");
    row.className = "stop-card-row";

    const name = document.createElement("span");
    name.className = "stop-card-name";
    name.textContent = stop.name;
    name.title = stop.name;

    row.append(name);
    btn.append(row);
    btn.addEventListener("click", () => {
      activeStopId = stop.id;
      activePhotoId = null;
      renderStopDetail(stop.id);
    });
    card.append(btn);

    if (showOrder) {
      const order = document.createElement("div");
      order.className = "stop-list-order";

      const up = document.createElement("button");
      up.type = "button";
      up.className = "stop-list-order-btn";
      up.setAttribute("aria-label", `${stop.name} 목록에서 위로`);
      up.textContent = "▲";
      up.disabled = index === 0;
      up.addEventListener("click", (e) => {
        e.stopPropagation();
        shiftStopOrder(stop.id, -1);
      });

      const down = document.createElement("button");
      down.type = "button";
      down.className = "stop-list-order-btn";
      down.setAttribute("aria-label", `${stop.name} 목록에서 아래로`);
      down.textContent = "▼";
      down.disabled = index === lastIndex;
      down.addEventListener("click", (e) => {
        e.stopPropagation();
        shiftStopOrder(stop.id, 1);
      });

      order.append(up, down);
      card.append(order);
    }

    li.append(card);
    list.append(li);
  });
  updateHomeIntroChrome();
  notifyBusStopsChanged();
}


function renderStopDetail(stopId, opts = {}) {
  const stop = busStops.find((s) => s.id === stopId);
  if (!stop) {
    showListView({ replaceRoute: true });
    return;
  }
  linkViewStop = null;
  renderStopDetailForStop(stop, { ...opts, stopId });
}

function renderStopDetailForStop(stop, opts = {}) {
  if (!stop) {
    showListView({ replaceRoute: true });
    return;
  }

  const photos = getStopPhotos(stop);
  if (!photos.length) {
    showListView({ replaceRoute: true });
    return;
  }

  const readOnly = Boolean(stop._linkView) || isBusLinkShareView();
  if (!readOnly) {
    activeStopId = stop.id;
  }

  if (!activePhotoId || !photos.some((p) => p.id === activePhotoId)) {
    activePhotoId = photos[photos.length - 1].id;
  }

  showDetailView({ preserveScroll: Boolean(opts.preserveScroll) });
  syncDetailReadOnly(readOnly);
  const title = document.querySelector("#detail-stop-name");
  const meta = document.querySelector("#detail-updated");
  const list = document.querySelector("#detail-photo-list");

  if (title) title.textContent = stop.name;
  if (meta) {
    meta.textContent = "";
    meta.hidden = true;
  }

  if (list) {
    list.replaceChildren();
    photos.forEach((p, index) => {
      const li = document.createElement("li");
      li.className = "detail-photo-card panel-lite";

      const hasLabel = photoHasCustomLabel(p);
      const labelTitle = document.createElement("p");
      labelTitle.className = "detail-photo-card-title";
      labelTitle.textContent = hasLabel
        ? displayPhotoLabel(p, index)
        : "버스 번호·애칭 적기";
      if (!hasLabel) labelTitle.classList.add("is-placeholder");

      const registeredAt = p.updatedAt || stop.updatedAt || "";
      const dateText = formatPhotoDateTime(registeredAt);
      const registeredBlock = document.createElement("div");
      registeredBlock.className = "detail-photo-card-registered";
      if (!dateText) {
        registeredBlock.hidden = true;
      } else {
        const registeredTitle = document.createElement("p");
        registeredTitle.className = "detail-photo-card-registered-title";
        registeredTitle.textContent = "사진 등록날짜 : ";
        const dateEl = document.createElement("time");
        dateEl.className = "detail-photo-card-date";
        dateEl.dateTime = registeredAt;
        dateEl.textContent = dateText;
        registeredBlock.append(registeredTitle, dateEl);
      }

      const hit = document.createElement("button");
      hit.type = "button";
      hit.className = "detail-photo-hit";
      hit.setAttribute("aria-label", `${displayPhotoLabel(p, index)} 크게 보기`);
      const img = document.createElement("img");
      img.src = p.photoThumb;
      img.alt = `${stop.name} ${displayPhotoLabel(p, index)}`;
      img.loading = index < 2 ? "eager" : "lazy";
      img.width = 960;
      img.height = 720;
      hit.append(img);
      hit.addEventListener("click", () => {
        if (typeof window.busAppOpenPhotoViewer === "function") {
          window.busAppOpenPhotoViewer(p);
        }
      });

      if (readOnly) {
        if (hasLabel) {
          li.append(labelTitle, registeredBlock, hit);
        } else {
          li.append(registeredBlock, hit);
        }
        const hint = document.createElement("p");
        hint.className = "detail-photo-card-hint detail-photo-card-hint--share";
        hint.textContent = "사진을 눌렀다 떼면 크게 볼 수 있습니다";
        li.append(hint);
      } else if (!readOnly) {
        const hint = document.createElement("p");
        hint.className = "detail-photo-card-hint";
        hint.textContent = "사진을 눌렀다 떼면 크게 볼 수 있습니다";

        const actions = document.createElement("div");
        actions.className = "detail-photo-card-actions";

        const photoManage = document.createElement("details");
        photoManage.className = "detail-fold detail-photo-manage";

        const manageSummary = document.createElement("summary");
        manageSummary.className = "detail-fold-summary";
        manageSummary.textContent = "사진 관리";

        const manageGrid = document.createElement("div");
        manageGrid.className = "detail-fold-grid";

        const btnRenamePhoto = createDetailTileButton("이 사진<br />이름 바꾸기", {
          icon: "pencil",
          onClick: () => {
            pendingStopAction = "rename-photo-label";
            pendingPhotoLabelEditId = p.id;
            openPhotoLabelDialog(p.label || "");
          },
        });

        const btnReplace = createDetailTileButton("이 사진<br />다시 찍기", {
          icon: "camera",
          onClick: () => beginReplacePhoto(stop, p.id),
        });

        const btnDeletePhoto = createDetailTileButton("이 사진<br />삭제", {
          icon: "trash",
          danger: true,
          className: "detail-tile-btn--span",
          onClick: () => deletePhotoFromStop(stop, p.id),
        });

        manageGrid.append(btnRenamePhoto, btnReplace, btnDeletePhoto);
        photoManage.append(manageSummary, manageGrid);
        actions.append(photoManage);
        li.append(labelTitle, registeredBlock, hit, hint, actions);
      } else {
        li.append(labelTitle, registeredBlock, hit);
      }
      list.append(li);
    });
  }

  setBusStatus("");
  if (!opts.skipRoute) {
    if (opts.linkToken) {
      commitBusRoute({ view: "link", token: opts.linkToken });
    } else {
      const route = { view: "stop", id: stop.id };
      const parsed =
        typeof window.busRoutes?.parse === "function" ? window.busRoutes.parse() : null;
      const sameStop =
        parsed?.view === "stop" && String(parsed.id) === String(stop.id);
      commitBusRoute(route, { replace: sameStop });
    }
  }
}

function formatPhotoDateTime(iso) {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()} ${d.getHours()}:${min}`;
  } catch {
    return "";
  }
}


/**
 * 저장용 사진: 크기 맞춤 + 대비·선명 보정 (OCR 없음)
 * @param {File} file
 * @param {number} maxWidth
 */
function effectivePhotoMaxWidth() {
  const narrow =
    window.matchMedia("(max-width: 768px)").matches ||
    /iPhone|iPad|Android/i.test(navigator.userAgent);
  return narrow ? Math.min(PHOTO_MAX_WIDTH, 1280) : PHOTO_MAX_WIDTH;
}

/** @param {File} file */
async function loadImageSourceFromFile(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return { kind: "bitmap", source: await createImageBitmap(file) };
    } catch {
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

/**
 * @param {File} file
 * @param {number} maxWidth
 * @param {(phase: "enhance" | "encode") => void} [progress]
 */
async function compressImageFile(file, maxWidth, progress) {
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

/** @type {boolean | undefined} */
let webpCanvasExportSupported;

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

/** 링크 공유 전용 — WebP 우선·시간표 보정 후 용량 맞춤 */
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

/**
 * @param {string} thumb
 */
async function shrinkPhotoThumbForLink(thumb, maxLen = PHOTO_LINK_DATA_URL_MAX) {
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

/** @param {string} dataUrl */
function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("image-load"));
    el.src = dataUrl;
  });
}

/** @param {HTMLCanvasElement} canvas */
async function encodeCanvasToShareableJpeg(canvas, maxLen = PHOTO_LINK_DATA_URL_MAX) {
  return fitCanvasDataUrlToByteLimit(canvas, maxLen, { preferWebp: false });
}

function yieldToUi() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}

/** 밝기에 맞춰 대비·선명도 자동 조절 (사용자 설정 없음) */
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


async function loadConfig() {
  try {
    const response = await fetch("./pwa.config.json", { cache: "no-store" });
    if (response.ok) pwaConfig = await response.json();
  } catch {
    pwaConfig = null;
  }
}

function applyConfigToHero() {
  if (!pwaConfig) return;
  const title = document.querySelector("#app-title");
  const lede = document.querySelector("#app-lede");
  if (title && pwaConfig.name) title.textContent = pwaConfig.name;
  if (lede && pwaConfig.description && !document.body.classList.contains("bus-app")) {
    lede.textContent = pwaConfig.description;
  }
}

function cachePrefix() {
  return pwaConfig?.cachePrefix || "pwa-starter";
}

function renderNetwork() {
  if (!netState) return;
  const online = navigator.onLine;
  netState.textContent = online ? "온라인" : "오프라인";
  netState.dataset.state = online ? "online" : "offline";
}

function renderDisplayMode() {
  if (!displayState) return;
  const installed = window.matchMedia("(display-mode: standalone)").matches
    || window.navigator.standalone === true;
  displayState.textContent = installed ? "설치된 앱" : "브라우저 탭";
  displayState.dataset.state = installed ? "installed" : "browser";
}

function bindServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    swState.textContent = "미지원";
    installHint.textContent = "이 브라우저는 서비스 워커를 지원하지 않습니다.";
    return;
  }

  if (location.protocol === "file:") {
    swState.textContent = "대기";
    swState.dataset.state = "waiting";
    installHint.textContent = "file:// 로 열면 서비스 워커가 등록되지 않습니다. serve.cmd 로 여세요.";
    return;
  }

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadOnControllerChange && !photoPipelineBusy) location.reload();
  });

  syncServiceWorker().catch((error) => {
    swState.textContent = "오류";
    swState.dataset.state = "waiting";
    installHint.textContent = `서비스 워커 등록 실패: ${error.message}`;
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      syncServiceWorker().catch(() => {});
    }
  });

  versionPollId = window.setInterval(() => {
    if (document.visibilityState === "visible") {
      syncServiceWorker().catch(() => {});
    }
  }, 3000);

  updateBtn.addEventListener("click", () => {
    if (document.body.classList.contains("bus-app")) {
      applyAppUpdate();
      return;
    }
    if (!registration?.waiting) return;
    reloadOnControllerChange = true;
    registration.waiting.postMessage({ type: "SKIP_WAITING" });
  });

  refreshCacheBtn?.addEventListener("click", refreshCacheList);
}

function getControllerBuild() {
  const script = navigator.serviceWorker.controller?.scriptURL;
  if (!script) return 0;
  const build = new URL(script, location.href).searchParams.get("build");
  return build ? Number(build) : 0;
}

async function fetchVersionInfo() {
  const response = await fetch(`./version.json?check=${Date.now()}`, { cache: "no-store" });
  if (!response.ok) return null;
  return response.json();
}

function isLocalDevHost() {
  const { hostname, protocol } = window.location;
  return protocol.startsWith("http")
    && (hostname === "localhost" || hostname === "127.0.0.1");
}

function cacheNameForBuild(build) {
  return build ? `${cachePrefix()}-${build}` : "";
}

function renderBuildStatus(serverBuild, controllerBuild, versionInfo) {
  const latestName =
    versionInfo?.cacheName || (serverBuild ? cacheNameForBuild(serverBuild) : "");
  const runningName = controllerBuild ? cacheNameForBuild(controllerBuild) : "";

  if (runningName && serverBuild && controllerBuild < serverBuild) {
    swVersion.textContent = `${runningName} → ${latestName}`;
    return;
  }

  swVersion.textContent = runningName || latestName || "서버 빌드 없음";
}

function setDevServerHint(versionInfo) {
  if (!isLocalDevHost()) {
    return;
  }

  if (!versionInfo) {
    installHint.textContent =
      "serve.cmd 로 서버를 켜 두세요. Live Server·파일 더블클릭으로는 빌드가 안 올라갑니다.";
    return;
  }

  if (installHint.textContent.includes("확인")) {
    installHint.textContent =
      "HTML·CSS·JS 저장 후 serve가 version.json을 올립니다(약 3초마다 확인).";
  }
}

async function syncServiceWorker() {
  const versionInfo = await fetchVersionInfo();
  const serverBuild = versionInfo?.build ?? 0;
  const controllerBuild = getControllerBuild();

  renderBuildStatus(serverBuild, controllerBuild, versionInfo);

  if (document.body.classList.contains("bus-app") && versionInfo) {
    const seen = readSeenAppVersion();
    if (seen && serverVersionIsNewer(versionInfo, seen)) {
      showAppUpdateBanner(versionInfo);
    }
  }
  setDevServerHint(versionInfo);

  if (!versionInfo) {
    swState.textContent = "서버 필요";
    swState.dataset.state = "waiting";
    updateBtn.hidden = true;
    return;
  }

  const swUrl = `./sw.js?build=${serverBuild}`;
  const shouldRegister =
    !registration ||
    (serverBuild !== controllerBuild && serverBuild !== registeredTargetBuild);

  if (shouldRegister) {
    registration = await navigator.serviceWorker.register(swUrl, { scope: "./" });
    registeredTargetBuild = serverBuild;
    watchUpdates(registration);
  }

  await registration.update();
  await navigator.serviceWorker.ready;

  const waiting = registration.waiting && navigator.serviceWorker.controller;
  if (serverBuild > controllerBuild && waiting) {
    showUpdate(serverBuild);
  } else {
    updateBtn.hidden = true;
    updateBtn.disabled = false;
    if (serverBuild > controllerBuild) {
      swState.textContent = "캐시 설치 중";
      swState.dataset.state = "waiting";
    } else {
      swState.textContent = "실행 중";
      swState.dataset.state = "active";
    }
  }

  if (lastListedBuild !== serverBuild) {
    lastListedBuild = serverBuild;
    await refreshCacheList();
  }
}

function watchUpdates(reg) {
  if (watchedRegistrations.has(reg)) return;
  watchedRegistrations.add(reg);

  if (reg.waiting && navigator.serviceWorker.controller) {
    const build = new URL(reg.waiting.scriptURL, location.href).searchParams.get("build");
    showUpdate(build ? Number(build) : undefined);
  }

  reg.addEventListener("updatefound", () => {
    const worker = reg.installing;
    if (!worker) return;
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed" && navigator.serviceWorker.controller) {
        syncServiceWorker().catch(() => {});
      }
    });
  });
}

function showUpdate(build) {
  if (document.body.classList.contains("bus-app")) {
    fetchVersionInfo().then((info) => {
      showAppUpdateBanner(info || (build != null ? { build } : null));
    });
    return;
  }
  updateBtn.hidden = false;
  updateBtn.disabled = false;
  swState.textContent = "업데이트 대기";
  swState.dataset.state = "waiting";
  const label = build ? `빌드 ${build}` : "새 버전";
  installHint.textContent =
    `${label} 캐시가 준비됐습니다. 업데이트 적용을 누르면 새 워커로 바뀝니다.`;
}

async function refreshCacheList() {
  if (!cacheList || !("caches" in window)) return;
  const names = await caches.keys();
  const items = [];
  for (const name of names) {
    const cache = await caches.open(name);
    const requests = await cache.keys();
    requests.forEach((request) => {
      items.push(`${name}  ·  ${new URL(request.url).pathname}`);
    });
  }
  cacheList.replaceChildren(
    ...items.map((label) => {
      const li = document.createElement("li");
      li.textContent = label;
      return li;
    })
  );
  if (!items.length) {
    const li = document.createElement("li");
    li.textContent = "캐시가 아직 없습니다.";
    cacheList.append(li);
  }
}

function normalizeBusStopsFromCloud(stops) {
  if (!Array.isArray(stops)) return [];
  return stops
    .filter((s) => {
      if (!s || typeof s.name !== "string") return false;
      return Boolean(getStopPhotos(s).length || typeof s.photoThumb === "string");
    })
    .map((s) =>
      normalizeStopPhotos({
        id: String(s.id || newStopId()),
        name: s.name,
        photoThumb: typeof s.photoThumb === "string" ? s.photoThumb : "",
        ocrText: typeof s.ocrText === "string" ? s.ocrText : "",
        sections: Array.isArray(s.sections) ? s.sections : [],
        photos: Array.isArray(s.photos) ? s.photos : [],
        updatedAt: s.updatedAt || new Date().toISOString(),
      })
    );
}

window.busAppGetLocalStopState = function busAppGetLocalStopState() {
  return {
    version: 4,
    stops: busStops,
    stateUpdatedAt: lastStateUpdatedAt || readPersistedStateUpdatedAt() || new Date().toISOString(),
  };
};

window.setBusStatus = setBusStatus;
window.busAppReadDocumentScrollY = readBusDocumentScrollY;
window.busAppQueuePageScrollRestore = queueBusPageScrollRestore;

window.busAppClearAllLocalData = function busAppClearAllLocalData() {
  busStops = [];
  activeStopId = null;
  activePhotoId = null;
  lastStateUpdatedAt = null;
  try {
    localStorage.removeItem(BUS_STORAGE_KEY);
    localStorage.removeItem("bus-timetable-v1");
  } catch {
    /* ignore */
  }
  if (window.BusLocalStore) {
    void window.BusLocalStore.clear().catch((error) => console.error(error));
  }
  showListView({ replaceRoute: true });
  renderStopList();
  updateHomeIntroChrome();
  notifyBusStopsChanged();
};

window.busAppApplyCloudStops = async function busAppApplyCloudStops(stops, meta) {
  const previousStops = busStops;
  const previousUpdatedAt = lastStateUpdatedAt;
  const normalized = normalizeBusStopsFromCloud(stops);
  const stateUpdatedAt =
    typeof meta?.stateUpdatedAt === "string" && meta.stateUpdatedAt
      ? meta.stateUpdatedAt
      : new Date().toISOString();
  const payload = { version: 4, stops: normalized, stateUpdatedAt };

  window.__busCloudSyncApplying = true;
  try {
    await writeBusSnapshotPayload(payload);
    busStops = normalized;
    lastStateUpdatedAt = stateUpdatedAt;
  } catch (error) {
    console.error(error);
    busStops = previousStops;
    lastStateUpdatedAt = previousUpdatedAt;
    setBusStatus(
      "기기에 저장하지 못했습니다. 저장 공간을 확인하거나 정류장·사진을 줄인 뒤 다시 시도해 주세요."
    );
    return false;
  } finally {
    window.__busCloudSyncApplying = false;
  }
  renderStopList();
  if (activeStopId) {
    const still = busStops.find((s) => s.id === activeStopId);
    if (still) renderStopDetail(activeStopId);
    else {
      activeStopId = null;
      showListView({ replaceRoute: true });
    }
  }
  return true;
};

window.busAppFlushLocalState = function busAppFlushLocalState() {
  if (!persistBusStateQueue) return Promise.resolve(true);
  return persistBusStateQueue.then(() => true).catch(() => false);
};
