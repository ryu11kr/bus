/* 버스첩 — 라우팅 · 브라우저 히스토리 · 화면 전환 컨트롤러 */
import { openStopFromLinkToken, renderAppSharePage } from "./link-share.js";
import {
  captureBusPageScrollAnchor,
  getBusFormModalScrollLockY,
  reinforceBusPageScrollAnchor,
  setBusPageScrollAnchorY,
  setBusStatus,
} from "./modal.js";
import {
  getActiveStopId,
  getBusStops,
  getLinkViewStop,
  setActivePhotoId,
  setActiveStopId,
  setLinkViewStop,
} from "./stop-store.js";

let busRouteSync = true;
/** 카톡 등 /l/ 링크로 연 뷰 — 뷰어 닫을 때 히스토리 복구용 */
let activeLinkShareToken = null;
let photoViewerHistoryPushed = false;

/** @type {{
 *   renderStopList: () => void,
 *   renderStopDetail: (stopId: string, opts?: object) => void,
 *   renderStopDetailForStop: (stop: object, opts?: object) => void,
 *   syncDetailReadOnly: (readOnly: boolean) => void,
 *   closeBusFormDialogsFromPopstate: () => boolean,
 *   closeBusFormDialogsForNavigation: () => boolean,
 *   getPwaConfig: () => object | null,
 * } | null} */
let historyDeps = null;

export function initBusHistoryDeps(deps) {
  historyDeps = deps;
}

export function setBusRouteSync(val) {
  busRouteSync = Boolean(val);
}

export function getActiveLinkShareToken() {
  if (activeLinkShareToken) return activeLinkShareToken;
  const route = typeof window.busRoutes?.parse === "function" ? window.busRoutes.parse() : null;
  if (route?.view === "link" && route.token) return String(route.token);
  return "";
}

export function setActiveLinkShareToken(token) {
  activeLinkShareToken = token ? String(token) : null;
}

export function isPhotoViewerHistoryPushed() {
  return photoViewerHistoryPushed;
}

export function setPhotoViewerHistoryPushed(val) {
  photoViewerHistoryPushed = Boolean(val);
}

export function collapseListPanelDetails() {
  document.querySelectorAll("#view-list details[open]").forEach((el) => {
    el.open = false;
  });
}

export function collapseDetailPanelDetails() {
  const stopManage = document.querySelector("#detail-stop-manage");
  if (stopManage) stopManage.open = false;
}

export function busRouteHistoryState(route) {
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

export function commitBusRoute(route, { replace = false } = {}) {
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

export function pushPhotoViewerHistoryEntry() {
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

export function popPhotoViewerHistoryEntry(savedScrollY) {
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

export function popBusFormDialogHistoryEntry() {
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

export function closePhotoViewerIfOpen() {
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

export function bindBusHistory() {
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
    if (historyDeps?.closeBusFormDialogsFromPopstate()) {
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

export function goBackOrList() {
  const viewerDialog = document.querySelector("#photo-viewer");
  if (viewerDialog?.open) {
    photoViewerHistoryPushed = false;
    viewerDialog.close();
    reinforceBusPageScrollAnchor();
  }
  if (historyDeps?.closeBusFormDialogsForNavigation()) return;
  setActiveStopId(null);
  setActivePhotoId(null);
  setLinkViewStop(null);
  activeLinkShareToken = null;
  showListView({ replaceRoute: true });
  setBusStatus("");
}

export function navigateBusRoute(route, { skipRoute = false, preserveScroll = false } = {}) {
  closePhotoViewerIfOpen();
  historyDeps?.closeBusFormDialogsForNavigation();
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
      renderStopDetailForStop: (s, o) => historyDeps?.renderStopDetailForStop(s, o),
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
      historyDeps?.renderStopDetail(stop.id, { skipRoute, preserveScroll });
      return;
    }
    if (route.linkToken) {
      openStopFromLinkToken(route.linkToken, { skipRoute }, {
        showListView,
        setAppTitleVisible,
        setActiveLinkShareToken: (t) => { activeLinkShareToken = t; },
        renderStopDetailForStop: (s, o) => historyDeps?.renderStopDetailForStop(s, o),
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

export function setAppTitleVisible(visible) {
  document.body.classList.toggle("bus-hide-app-title", !visible);
  const lede = document.querySelector("#app-lede");
  if (!lede) return;
  if (!visible) lede.hidden = true;
  else updateHomeIntroChrome();
}

export function scrollBusMainToTop() {
  if (
    document.body.classList.contains("bus-modal-scroll-lock") ||
    document.body.classList.contains("photo-viewer-lock")
  ) {
    return;
  }
  window.scrollTo(0, 0);
}

export function showListView(opts = {}) {
  const detail = document.querySelector("#view-detail");
  const share = document.querySelector("#view-app-share");
  const guide = document.querySelector("#view-service-guide");
  const fromSubView =
    Boolean(detail && !detail.hasAttribute("hidden")) ||
    Boolean(share && !share.hasAttribute("hidden")) ||
    Boolean(guide && !guide.hasAttribute("hidden"));

  setLinkViewStop(null);
  activeLinkShareToken = null;
  historyDeps?.syncDetailReadOnly(false);
  setActiveStopId(null);
  setActivePhotoId(null);
  collapseDetailPanelDetails();
  setAppTitleVisible(true);
  document.querySelector("#view-list")?.removeAttribute("hidden");
  document.querySelector("#view-detail")?.setAttribute("hidden", "");
  document.querySelector("#view-app-share")?.setAttribute("hidden", "");
  document.querySelector("#view-service-guide")?.setAttribute("hidden", "");
  historyDeps?.renderStopList();
  syncHomeIntroForCurrentView();
  if (!opts.skipRoute) {
    commitBusRoute({ view: "list" }, { replace: Boolean(opts.replaceRoute) });
  }
  if (fromSubView) scrollBusMainToTop();
}

export function showDetailView(opts = {}) {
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

export function showAppShareView(opts = {}) {
  collapseListPanelDetails();
  const stopManage = document.querySelector("#detail-stop-manage");
  if (stopManage) stopManage.open = false;
  setAppTitleVisible(false);
  document.querySelector("#view-list")?.setAttribute("hidden", "");
  document.querySelector("#view-detail")?.setAttribute("hidden", "");
  document.querySelector("#view-service-guide")?.setAttribute("hidden", "");
  document.querySelector("#view-app-share")?.removeAttribute("hidden");
  syncHomeIntroForCurrentView();
  renderAppSharePage(historyDeps?.getPwaConfig() || null);
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (!opts.skipRoute) {
    commitBusRoute({ view: "share" });
  }
}

export function showServiceGuideView(opts = {}) {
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

export function updateHomeIntroChrome() {
  const lede = document.querySelector("#app-lede");
  if (lede) lede.hidden = getBusStops().length > 0;
}

export function syncHomeIntroForCurrentView() {
  const list = document.querySelector("#view-list");
  const onHomeList = list && !list.hasAttribute("hidden");
  const lede = document.querySelector("#app-lede");
  if (!onHomeList) {
    if (lede) lede.hidden = true;
    return;
  }
  updateHomeIntroChrome();
}
