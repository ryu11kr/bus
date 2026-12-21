/* 버스첩 — 앱 부팅 · 라우팅/히스토리 · 목록/상세 UI 렌더링 및 이벤트 연결 */
import { initAppUpdater } from "./app-updater.js";
import { initBusPwaInstall } from "./bus-pwa-install.js";
import {
  openStopFromLinkToken,
  renderAppSharePage,
  shareActiveStopLink,
  shareAppPublicLink,
} from "./link-share.js";
import {
  bindBusFormModalScrollLock,
  bindBusStatusDialog,
  captureBusPageScrollAnchor,
  clearDetailInlineBusStatus,
  getBusFormModalScrollLockY,
  isBusFormDialogOpen,
  peekBusPendingScrollY,
  reinforceBusPageScrollAnchor,
  restoreBusPendingScrollAfterBoot,
  setBusPageScrollAnchorY,
  setBusStatus,
  syncBusFormModalScrollLock,
} from "./modal.js";
import {
  compressImageFile,
  effectivePhotoMaxWidth,
  formatPhotoDateTime,
} from "./photo-processor.js";
import { bindPhotoViewer } from "./photo-viewer.js";
import {
  displayPhotoLabel,
  getActivePhoto,
  getActivePhotoId,
  getActiveStop,
  getActiveStopId,
  getBusStops,
  getStopPhotos,
  loadBusState,
  loadBusStateAsync,
  maxPhotosPerStop,
  newStopId,
  normalizeStopPhotos,
  photoFromDraft,
  photoHasCustomLabel,
  registerStopStoreBridges,
  saveBusState,
  setActivePhotoId,
  setActiveStopId,
  setBusStops,
  setLinkViewStop,
  getLinkViewStop,
} from "./stop-store.js";

/** @type {{ cachePrefix?: string; name?: string; description?: string; publicUrl?: string } | null} */
let pwaConfig = null;

const netState = document.querySelector("#net-state");
const displayState = document.querySelector("#display-state");

/** @type {{ photoThumb: string } | null} */
let pendingStopDraft = null;
/** @type {"new" | "replace" | "rename" | "add-photo" | "replace-photo" | "photo-label" | "rename-photo-label" | "new-photo-label" | null} */
let pendingStopAction = null;
/** @type {string | null} */
let pendingPhotoLabelEditId = null;
/** @type {string | null} */
let pendingNewStopName = null;
/** @type {string | null} */
let replaceStopId = null;
/** @type {string | null} */
let replacePhotoId = null;
/** 사진 처리 중 — 자동 업데이트 새로고침 방지 */
let photoPipelineBusy = false;
let busRouteSync = true;
/** 카톡 등 /l/ 링크로 연 뷰 — 뷰어 닫을 때 히스토리 복구용 */
let activeLinkShareToken = null;

let photoViewerHistoryPushed = false;
let busFormDialogHistoryPushed = false;
let busFormDialogClosingFromPopstate = false;

init();

async function init() {
  await loadConfig();
  applyConfigToHero();
  renderNetwork();
  renderDisplayMode();
  initBusPwaInstall({ setStatus: setBusStatus });
  initAppUpdater({ isBusy: () => photoPipelineBusy }).catch(() => {});

  if (window.BusLocalStore) {
    try {
      await window.BusLocalStore.ready();
      await loadBusStateAsync();
    } catch (error) {
      console.error(error);
      setBusStops([]);
    }
  } else {
    loadBusState();
  }

  registerStopStoreBridges({
    showListView,
    renderStopList,
    renderStopDetail,
    updateHomeIntroChrome,
    notifyBusStopsChanged,
  });

  initApp();
  window.addEventListener("online", renderNetwork);
  window.addEventListener("offline", renderNetwork);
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
  if (lede && pwaConfig.description && !lede.closest("body.bus-app")) {
    lede.textContent = pwaConfig.description;
  }
}

function renderNetwork() {
  if (!netState) return;
  const online = navigator.onLine;
  netState.textContent = online ? "온라인" : "오프라인";
  netState.dataset.state = online ? "online" : "offline";
}

function renderDisplayMode() {
  if (!displayState) return;
  const installed =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;
  displayState.textContent = installed ? "설치된 앱" : "브라우저 탭";
  displayState.dataset.state = installed ? "installed" : "browser";
}

function initApp() {
  if (!document.body.classList.contains("bus-app")) return;

  try {
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  } catch {
    /* ignore */
  }

  bindBusUi();
  bindBusFormModalScrollLock((closedDialogId) => {
    syncBusFormDialogHistoryAfterClose(closedDialogId);
  });
  bindBusStatusDialog();
  bindAppShareUi();
  bindServiceGuideUi();
  bindPhotoViewer({
    getActiveStop,
    getActivePhoto,
    getStopPhotos,
    photoHasCustomLabel,
    displayPhotoLabel,
    pushPhotoViewerHistoryEntry,
    popPhotoViewerHistoryEntry,
    consumePhotoViewerHistoryFlag: () => {
      const was = photoViewerHistoryPushed;
      photoViewerHistoryPushed = false;
      return was;
    },
  });
  bindSamsungPinchGuard();
  bindBusHistory();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") {
      collapseListPanelDetails();
    }
  });
  window.addEventListener("pagehide", collapseListPanelDetails);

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
  } else if (initialRoute.view === "guide") {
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
}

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

function ensureActiveStopDetailView() {
  const activeStopId = getActiveStopId();
  if (!activeStopId || getLinkViewStop()) return;
  const stop = getBusStops().find((s) => s.id === activeStopId);
  if (!stop) return;
  const detail = document.querySelector("#view-detail");
  if (detail?.hasAttribute("hidden")) {
    renderStopDetail(activeStopId, { skipRoute: true });
  }
}

function syncBusFormDialogHistoryAfterClose(closedDialogId = "") {
  if (busFormDialogClosingFromPopstate) return;
  if (isBusFormDialogOpen()) return;

  const statusDialogClosed = closedDialogId === "bus-status-dialog";

  if (!busFormDialogHistoryPushed) {
    if (statusDialogClosed) ensureActiveStopDetailView();
    return;
  }
  busFormDialogHistoryPushed = false;

  const activeStopId = getActiveStopId();
  if (statusDialogClosed && activeStopId && !getLinkViewStop()) {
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
    const savedScrollY = getBusFormModalScrollLockY() || captureBusPageScrollAnchor();
    setBusPageScrollAnchorY(savedScrollY);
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

function bindBusUi() {
  const fileCamera = document.querySelector("#file-camera");
  const fileAlbum = document.querySelector("#file-album");
  const btnNewCamera = document.querySelector("#btn-new-camera");
  const btnNewAlbum = document.querySelector("#btn-new-album");
  const btnBack = document.querySelector("#btn-back-list");
  const btnBackTop = document.querySelector("#btn-back-list-top");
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
  btnBackTop?.addEventListener("click", () => goBackOrList());
  btnShareStop?.addEventListener("click", () => {
    shareActiveStopLink(pwaConfig).catch(() => {});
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
    setBusStops(getBusStops().filter((s) => s.id !== stop.id));
    setActiveStopId(null);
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

    const busStops = getBusStops();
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
          setActiveStopId(stop.id);
          setActivePhotoId(photo.id);
          saveBusState();
          renderStopDetail(stop.id);
          renderStopList();
          statusMessage = "시간표 사진을 추가했습니다.";
        }
      }
    } else if (action === "new-photo-label" && draft && newName) {
      const stop = createStopFromDraft(draft, newName, photoLabel);
      busStops.unshift(stop);
      setBusStops(busStops);
      setActiveStopId(stop.id);
      setActivePhotoId(getStopPhotos(stop).at(-1)?.id || null);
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
    const busStops = getBusStops();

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
      const targetId = replacePhotoId || getActivePhotoId() || photos[photos.length - 1]?.id;
      const old = photos.find((p) => p.id === targetId);
      const photo = photoFromDraft(pendingStopDraft, old?.label || "");
      if (old) photo.id = old.id;
      const idx = stop.photos.findIndex((p) => p.id === targetId);
      if (idx >= 0) stop.photos[idx] = photo;
      else stop.photos.push(photo);
      stop.updatedAt = new Date().toISOString();
      normalizeStopPhotos(stop);
      setActiveStopId(stop.id);
      setActivePhotoId(photo.id);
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

function isBusLinkShareView() {
  if (getLinkViewStop()) return true;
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
  const backTopBtn = document.querySelector("#btn-back-list-top");
  if (backTopBtn) backTopBtn.hidden = readOnly;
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
  setActivePhotoId(photoId);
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
    setBusStops(getBusStops().filter((s) => s.id !== stop.id));
    setActiveStopId(null);
    setActivePhotoId(null);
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
  setActivePhotoId(getStopPhotos(stop).at(-1)?.id || null);
  saveBusState();
  renderStopDetail(stop.id);
  renderStopList();
  setBusStatus("사진을 삭제했습니다.");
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
  if (route.view === "guide") return { view: "guide" };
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

function popPhotoViewerHistoryEntry(savedScrollY) {
  const y = Number.isFinite(savedScrollY) ? savedScrollY : captureBusPageScrollAnchor();
  setBusPageScrollAnchorY(y);
  busRouteSync = false;
  try {
    history.back();
  } catch (err) {
    console.error(err);
  }
  busRouteSync = true;
  reinforceBusPageScrollAnchor();
}

function popBusFormDialogHistoryEntry() {
  const savedScrollY = getBusFormModalScrollLockY() || captureBusPageScrollAnchor();
  setBusPageScrollAnchorY(savedScrollY);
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
  if (getLinkViewStop()) {
    if (route?.view === "link") return true;
    if (route?.view === "list" && getActiveLinkShareToken()) return true;
  }
  if (route?.view === "stop" && route.id) {
    return getActiveStopId() === route.id;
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
      captureBusPageScrollAnchor();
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
      if (getLinkViewStop() && route.view === "list") {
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
  setActiveStopId(null);
  setActivePhotoId(null);
  setLinkViewStop(null);
  activeLinkShareToken = null;
  showListView({ replaceRoute: true });
  setBusStatus("");
}

function navigateBusRoute(route, { skipRoute = false, preserveScroll = false } = {}) {
  closePhotoViewerIfOpen();
  closeBusFormDialogsForNavigation();
  if (!route || route.view === "list") {
    setActiveStopId(null);
    setActivePhotoId(null);
    setLinkViewStop(null);
    activeLinkShareToken = null;
    showListView({ skipRoute, replaceRoute: true });
    return;
  }
  if (route.view === "link" && route.token) {
    openStopFromLinkToken(route.token, { skipRoute }, {
      showListView,
      setAppTitleVisible,
      setActiveLinkShareToken: (t) => { activeLinkShareToken = t; },
      renderStopDetailForStop,
    });
    return;
  }
  if (route.view === "share") {
    showAppShareView({ skipRoute });
    return;
  }
  if (route.view === "guide") {
    showServiceGuideView({ skipRoute });
    return;
  }
  if (route.view === "stop" && route.id) {
    const stop = getBusStops().find((s) => s.id === route.id);
    if (stop) {
      setActiveStopId(stop.id);
      setLinkViewStop(null);
      activeLinkShareToken = null;
      renderStopDetail(stop.id, { skipRoute, preserveScroll });
      return;
    }
    if (route.linkToken) {
      openStopFromLinkToken(route.linkToken, { skipRoute }, {
        showListView,
        setAppTitleVisible,
        setActiveLinkShareToken: (t) => { activeLinkShareToken = t; },
        renderStopDetailForStop,
      });
      return;
    }
    const legacyName = route.params?.get("n") || "";
    setActiveStopId(null);
    setActivePhotoId(null);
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

function setAppTitleVisible(visible) {
  document.body.classList.toggle("bus-hide-app-title", !visible);
  const lede = document.querySelector("#app-lede");
  if (!lede) return;
  if (!visible) lede.hidden = true;
  else updateHomeIntroChrome();
}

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
  const guide = document.querySelector("#view-service-guide");
  const fromSubView =
    Boolean(detail && !detail.hasAttribute("hidden")) ||
    Boolean(share && !share.hasAttribute("hidden")) ||
    Boolean(guide && !guide.hasAttribute("hidden"));

  setLinkViewStop(null);
  activeLinkShareToken = null;
  syncDetailReadOnly(false);
  setActiveStopId(null);
  setActivePhotoId(null);
  collapseDetailPanelDetails();
  setAppTitleVisible(true);
  document.querySelector("#view-list")?.removeAttribute("hidden");
  document.querySelector("#view-detail")?.setAttribute("hidden", "");
  document.querySelector("#view-app-share")?.setAttribute("hidden", "");
  document.querySelector("#view-service-guide")?.setAttribute("hidden", "");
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
  const stopManage = document.querySelector("#detail-stop-manage");
  if (stopManage) stopManage.open = false;
  setAppTitleVisible(false);
  document.querySelector("#view-list")?.setAttribute("hidden", "");
  document.querySelector("#view-app-share")?.setAttribute("hidden", "");
  document.querySelector("#view-service-guide")?.setAttribute("hidden", "");
  document.querySelector("#view-detail")?.removeAttribute("hidden");
  syncHomeIntroForCurrentView();
  if (enteringFromList && !opts.preserveScroll) scrollBusMainToTop();
}

function showAppShareView(opts = {}) {
  collapseListPanelDetails();
  const stopManage = document.querySelector("#detail-stop-manage");
  if (stopManage) stopManage.open = false;
  setAppTitleVisible(false);
  document.querySelector("#view-list")?.setAttribute("hidden", "");
  document.querySelector("#view-detail")?.setAttribute("hidden", "");
  document.querySelector("#view-service-guide")?.setAttribute("hidden", "");
  document.querySelector("#view-app-share")?.removeAttribute("hidden");
  syncHomeIntroForCurrentView();
  renderAppSharePage(pwaConfig);
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (!opts.skipRoute) {
    commitBusRoute({ view: "share" });
  }
}

function showServiceGuideView(opts = {}) {
  collapseListPanelDetails();
  const stopManage = document.querySelector("#detail-stop-manage");
  if (stopManage) stopManage.open = false;
  setAppTitleVisible(false);
  document.querySelector("#view-list")?.setAttribute("hidden", "");
  document.querySelector("#view-detail")?.setAttribute("hidden", "");
  document.querySelector("#view-app-share")?.setAttribute("hidden", "");
  document.querySelector("#view-service-guide")?.removeAttribute("hidden");
  syncHomeIntroForCurrentView();
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (!opts.skipRoute) {
    commitBusRoute({ view: "guide" });
  }
}

async function resetAllDeviceData() {
  try {
    localStorage.clear();
  } catch {
    /* ignore */
  }
  try {
    sessionStorage.clear();
  } catch {
    /* ignore */
  }
  if (window.BusLocalStore) {
    try {
      await window.BusLocalStore.clear();
    } catch {
      /* ignore */
    }
  }
  if (typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function") {
    try {
      const dbs = await indexedDB.databases();
      await Promise.all(
        dbs
          .filter((db) => db?.name)
          .map(
            (db) =>
              new Promise((resolve) => {
                const req = indexedDB.deleteDatabase(db.name);
                req.onsuccess = () => resolve();
                req.onerror = () => resolve();
                req.onblocked = () => resolve();
              })
          )
      );
    } catch {
      /* ignore */
    }
  }
  if ("caches" in window) {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    } catch {
      /* ignore */
    }
  }
  if ("serviceWorker" in navigator) {
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((reg) => reg.unregister()));
    } catch {
      /* ignore */
    }
  }

  setBusStops([]);
  setActiveStopId(null);
  setActivePhotoId(null);
  setLinkViewStop(null);
  activeLinkShareToken = null;
  showListView({ replaceRoute: true });
  renderStopList();
  updateHomeIntroChrome();
  notifyBusStopsChanged();
  setBusStatus("이 기기의 모든 데이터를 초기화했습니다.");
}

function bindServiceGuideUi() {
  document.querySelector("#service-guide-btn")?.addEventListener("click", () => {
    showServiceGuideView();
  });
  document.querySelector("#btn-back-from-service-guide")?.addEventListener("click", () => {
    goBackOrList();
  });
  document.querySelector("#btn-back-from-service-guide-top")?.addEventListener("click", () => {
    goBackOrList();
  });

  const resetDialog = document.querySelector("#device-reset-dialog");
  const openResetBtn = document.querySelector("#btn-open-reset-device");
  const cancelResetBtn = document.querySelector("#btn-cancel-reset-device");
  const confirmResetBtn = document.querySelector("#btn-confirm-reset-device");

  openResetBtn?.addEventListener("click", () => {
    if (!resetDialog) return;
    if (typeof resetDialog.showModal === "function") {
      resetDialog.showModal();
      syncBusFormModalScrollLock();
    }
  });

  cancelResetBtn?.addEventListener("click", () => {
    if (resetDialog?.open) resetDialog.close();
  });

  resetDialog?.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (resetDialog.open) resetDialog.close();
  });

  confirmResetBtn?.addEventListener("click", async () => {
    if (confirmResetBtn.disabled) return;
    confirmResetBtn.disabled = true;
    try {
      if (resetDialog?.open) resetDialog.close();
      syncBusFormModalScrollLock();
      await resetAllDeviceData();
    } finally {
      confirmResetBtn.disabled = false;
    }
  });
}

function bindAppShareUi() {
  document.querySelector("#app-share-btn")?.addEventListener("click", () => {
    showAppShareView();
  });
  document.querySelector("#app-share-url-btn")?.addEventListener("click", () => {
    shareAppPublicLink(pwaConfig).catch(() => {});
  });
  document.querySelector("#btn-back-from-app-share")?.addEventListener("click", () => {
    goBackOrList();
  });
}

function updateHomeIntroChrome() {
  const lede = document.querySelector("#app-lede");
  if (lede) lede.hidden = getBusStops().length > 0;
}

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
      new CustomEvent("bus-stops-changed", { detail: { count: getBusStops().length } })
    );
  } catch {
    /* ignore */
  }
}

function shiftStopOrder(stopId, delta) {
  const busStops = getBusStops();
  const from = busStops.findIndex((s) => s.id === stopId);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= busStops.length) return;
  const next = [...busStops];
  [next[from], next[to]] = [next[to], next[from]];
  setBusStops(next);
  saveBusState({ listOrderChanged: true });
  renderStopList();
}

function renderStopList() {
  const list = document.querySelector("#stop-list");
  const empty = document.querySelector("#stop-list-empty");
  if (!list || !empty) return;

  const busStops = getBusStops();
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

    const iconBox = document.createElement("span");
    iconBox.className = "stop-card-icon shrink-0";
    iconBox.setAttribute("aria-hidden", "true");
    iconBox.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6M15 6v6M2 12h19.6M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/></svg>';

    const name = document.createElement("span");
    name.className = "stop-card-name";
    name.textContent = stop.name;
    name.title = stop.name;

    const cta = document.createElement("span");
    cta.className = "stop-card-cta";
    cta.setAttribute("aria-hidden", "true");
    cta.textContent = "시간표 보기 ›";

    row.append(iconBox, name, cta);
    btn.append(row);
    btn.addEventListener("click", () => {
      setActiveStopId(stop.id);
      setActivePhotoId(null);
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
  const stop = getBusStops().find((s) => s.id === stopId);
  if (!stop) {
    showListView({ replaceRoute: true });
    return;
  }
  setLinkViewStop(null);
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
    setActiveStopId(stop.id);
  }

  const currentPhotoId = getActivePhotoId();
  if (!currentPhotoId || !photos.some((p) => p.id === currentPhotoId)) {
    setActivePhotoId(photos[photos.length - 1].id);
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

      const createZoomBtn = () => {
        const zoomBtn = document.createElement("button");
        zoomBtn.type = "button";
        zoomBtn.className = "big-btn primary detail-photo-zoom-btn";
        zoomBtn.innerHTML =
          '<svg class="shrink-0" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/></svg><span>시간표 크게 보기</span>';
        zoomBtn.addEventListener("click", () => {
          if (typeof window.busAppOpenPhotoViewer === "function") {
            window.busAppOpenPhotoViewer(p);
          }
        });
        return zoomBtn;
      };

      if (readOnly) {
        if (hasLabel) {
          li.append(labelTitle, registeredBlock, hit);
        } else {
          li.append(registeredBlock, hit);
        }
        li.append(createZoomBtn());
        list.append(li);
      } else {
        const zoomBtn = createZoomBtn();

        const photoManage = document.createElement("details");
        photoManage.className = "detail-fold detail-photo-manage";

        const manageSummary = document.createElement("summary");
        manageSummary.className = "detail-fold-summary";
        manageSummary.innerHTML =
          '<span class="detail-fold-summary-label"><svg class="detail-fold-summary-icon shrink-0" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg><span>사진 관리</span></span>';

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
        li.append(labelTitle, registeredBlock, hit, zoomBtn);
        list.append(li);

        const manageRow = document.createElement("li");
        manageRow.className = "detail-photo-manage-row";
        manageRow.append(photoManage);
        list.append(manageRow);
      }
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
