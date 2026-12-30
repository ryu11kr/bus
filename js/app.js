/* 버스첩 — 앱 부팅 · 라우팅/히스토리 · 목록/상세 UI 렌더링 및 이벤트 연결 */
import { initAppUpdater } from "./app-updater.js";
import {
  initBusDetailDeps,
  renderStopDetail,
  renderStopDetailForStop,
  syncDetailReadOnly,
} from "./bus-detail.js";
import { bindAppShareUi, bindServiceGuideUi } from "./bus-guide.js";
import {
  bindBusHistory,
  busRouteHistoryState,
  collapseListPanelDetails,
  commitBusRoute,
  goBackOrList,
  initBusHistoryDeps,
  isPhotoViewerHistoryPushed,
  navigateBusRoute,
  popBusFormDialogHistoryEntry,
  popPhotoViewerHistoryEntry,
  pushPhotoViewerHistoryEntry,
  setActiveLinkShareToken,
  setBusRouteSync,
  setPhotoViewerHistoryPushed,
  showAppShareView,
  showListView,
  showServiceGuideView,
  syncHomeIntroForCurrentView,
  updateHomeIntroChrome,
} from "./bus-history.js";
import { initBusPwaInstall } from "./bus-pwa-install.js";
import { shareActiveStopLink } from "./link-share.js";
import {
  bindBusFormModalScrollLock,
  bindBusStatusDialog,
  clearDetailInlineBusStatus,
  isBusFormDialogOpen,
  peekBusPendingScrollY,
  restoreBusPendingScrollAfterBoot,
  setBusStatus,
  syncBusFormModalScrollLock,
} from "./modal.js";
import {
  compressImageFile,
  effectivePhotoMaxWidth,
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
    const response = await fetch("./pwa.config.json");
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

  initBusHistoryDeps({
    renderStopList,
    renderStopDetail,
    renderStopDetailForStop,
    syncDetailReadOnly,
    closeBusFormDialogsFromPopstate,
    closeBusFormDialogsForNavigation,
    getPwaConfig: () => pwaConfig,
  });
  initBusDetailDeps({
    onRenamePhoto: (photoId, currentLabel) => {
      pendingStopAction = "rename-photo-label";
      pendingPhotoLabelEditId = photoId;
      openPhotoLabelDialog(currentLabel);
    },
    onReplacePhoto: (stop, photoId) => beginReplacePhoto(stop, photoId),
    onDeletePhoto: (stop, photoId) => deletePhotoFromStop(stop, photoId),
  });

  bindBusUi();
  bindBusFormModalScrollLock((closedDialogId) => {
    syncBusFormDialogHistoryAfterClose(closedDialogId);
  });
  bindBusStatusDialog();
  const guideDeps = {
    showListView,
    showAppShareView,
    showServiceGuideView,
    goBackOrList,
    renderStopList,
    updateHomeIntroChrome,
    notifyBusStopsChanged,
    clearActiveLinkShareToken: () => setActiveLinkShareToken(null),
    getPwaConfig: () => pwaConfig,
  };
  bindAppShareUi(guideDeps);
  bindServiceGuideUi(guideDeps);
  bindPhotoViewer({
    getActiveStop,
    getActivePhoto,
    getStopPhotos,
    photoHasCustomLabel,
    displayPhotoLabel,
    pushPhotoViewerHistoryEntry,
    popPhotoViewerHistoryEntry,
    consumePhotoViewerHistoryFlag: () => {
      const was = isPhotoViewerHistoryPushed();
      setPhotoViewerHistoryPushed(false);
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
  setBusRouteSync(false);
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
    setActiveLinkShareToken(String(initialRoute.token));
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
  setBusRouteSync(true);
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

    const name = document.createElement("span");
    name.className = "stop-card-name";
    name.textContent = stop.name;
    name.title = stop.name;

    row.append(name);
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
