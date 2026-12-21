/* 버스첩 — 모달 스크롤 잠금 · 상태 다이얼로그 · 폼 다이얼로그 공통 제어 */

const BUS_PENDING_SCROLL_Y_KEY = "bus-pending-scroll-y";

let photoViewerScrollLockY = 0;
let busFormModalScrollLockY = 0;
let busPageScrollAnchorY = 0;
let busFormModalScrollLockBound = false;
let busStatusDialogBound = false;

/** @type {{ onAfterStatusDialogClose?: () => void, onAbortFormFlow?: () => void, onReplaceStopDetail?: () => void }} */
let modalHooks = {};

export function configureModalHooks(hooks = {}) {
  modalHooks = { ...modalHooks, ...hooks };
}

export function persistBusScrollForReload() {
  try {
    const y = captureBusPageScrollAnchor();
    sessionStorage.setItem(BUS_PENDING_SCROLL_Y_KEY, String(y));
  } catch {
    /* ignore */
  }
}

export function peekBusPendingScrollY() {
  try {
    const raw = sessionStorage.getItem(BUS_PENDING_SCROLL_Y_KEY);
    if (raw == null) return null;
    const y = Number(raw);
    return Number.isFinite(y) && y >= 0 ? y : null;
  } catch {
    return null;
  }
}

export function clearBusPendingScrollY() {
  try {
    sessionStorage.removeItem(BUS_PENDING_SCROLL_Y_KEY);
  } catch {
    /* ignore */
  }
}

export function restoreBusPendingScrollAfterBoot() {
  const y = peekBusPendingScrollY();
  if (y == null) return;
  busPageScrollAnchorY = y;
  busFormModalScrollLockY = y;
  photoViewerScrollLockY = y;
  reinforceBusPageScrollAnchor();
}

export function getBusPageScrollAnchorY() {
  return busPageScrollAnchorY;
}

export function setBusPageScrollAnchorY(y) {
  busPageScrollAnchorY = Number.isFinite(y) ? y : 0;
}

export function getBusFormModalScrollLockY() {
  return busFormModalScrollLockY;
}

function scrollYFromBodyTopStyle() {
  const top = document.body.style.top;
  if (!top || top === "auto") return NaN;
  const n = parseFloat(top);
  return Number.isFinite(n) ? Math.abs(n) : NaN;
}

export function readBusDocumentScrollY() {
  const fromTop = scrollYFromBodyTopStyle();
  if (document.body.classList.contains("photo-viewer-lock")) {
    return Number.isFinite(fromTop) ? fromTop : photoViewerScrollLockY;
  }
  if (document.body.classList.contains("bus-modal-scroll-lock")) {
    return Number.isFinite(fromTop) ? fromTop : busFormModalScrollLockY;
  }
  return window.scrollY || document.documentElement.scrollTop || 0;
}

export function clearBusPageScrollLockStyleIfIdle() {
  if (
    document.body.classList.contains("bus-modal-scroll-lock") ||
    document.body.classList.contains("photo-viewer-lock")
  ) {
    return;
  }
  document.body.style.top = "";
}

export function queueBusPageScrollRestore(y) {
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

export function captureBusPageScrollAnchor() {
  const pending = peekBusPendingScrollY();
  const y = pending != null ? pending : readBusDocumentScrollY();
  busPageScrollAnchorY = Number.isFinite(y) ? y : 0;
  photoViewerScrollLockY = busPageScrollAnchorY;
  busFormModalScrollLockY = busPageScrollAnchorY;
  return busPageScrollAnchorY;
}

export function reinforceBusPageScrollAnchor() {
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

/** 범용 스크롤 잠금 (업데이트 완료 모달 등) */
export function pushScrollLock() {
  if (
    document.body.classList.contains("bus-modal-scroll-lock") ||
    document.body.classList.contains("photo-viewer-lock")
  ) {
    return;
  }
  const y = peekBusPendingScrollY() ?? captureBusPageScrollAnchor();
  busFormModalScrollLockY = y;
  busPageScrollAnchorY = y;
  document.body.classList.add("bus-modal-scroll-lock");
  document.body.style.top = `-${y}px`;
}

export function popScrollLock() {
  if (isBusFormModalScrollLockHeldByDialog() || isOtherBusModalScrollLockOpen()) return;
  if (document.body.classList.contains("bus-modal-scroll-lock")) {
    busPageScrollAnchorY = busFormModalScrollLockY || busPageScrollAnchorY;
    document.body.classList.remove("bus-modal-scroll-lock");
    clearBusPageScrollLockStyleIfIdle();
    reinforceBusPageScrollAnchor();
  }
  clearBusPendingScrollY();
}

export function isUpdateCompleteModalOpen() {
  const modal = document.getElementById("update-complete-modal");
  return Boolean(modal && !modal.hidden);
}

export function isBusFormDialogOpen() {
  const ids = ["stop-name-dialog", "photo-label-dialog", "bus-status-dialog", "device-reset-dialog"];
  return ids.some((id) => document.querySelector(`#${id}`)?.open);
}

export function isOtherBusModalScrollLockOpen() {
  const share = document.querySelector("#bus-share-popup");
  const hint = document.querySelector("#bus-share-hint-dialog");
  return Boolean(share?.open || hint?.open);
}

export function isBusFormModalScrollLockHeldByDialog() {
  return isBusFormDialogOpen() || isUpdateCompleteModalOpen();
}

export function syncBusFormModalScrollLock() {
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

export function lockPageForPhotoViewer() {
  if (document.body.classList.contains("photo-viewer-lock")) return;
  photoViewerScrollLockY = captureBusPageScrollAnchor();
  document.body.classList.add("photo-viewer-lock");
  document.body.style.top = `-${photoViewerScrollLockY}px`;
}

export function unlockPageForPhotoViewer() {
  if (!document.body.classList.contains("photo-viewer-lock")) return;
  busPageScrollAnchorY = photoViewerScrollLockY || busPageScrollAnchorY;
  document.body.classList.remove("photo-viewer-lock");
  clearBusPageScrollLockStyleIfIdle();
  reinforceBusPageScrollAnchor();
}

export function bindBusFormModalScrollLock(onDialogClose) {
  if (busFormModalScrollLockBound) return;
  busFormModalScrollLockBound = true;
  for (const id of ["stop-name-dialog", "photo-label-dialog", "bus-status-dialog", "device-reset-dialog"]) {
    const dlg = document.querySelector(`#${id}`);
    dlg?.addEventListener("close", () => {
      syncBusFormModalScrollLock();
      if (typeof onDialogClose === "function") onDialogClose(dlg.id);
    });
  }
}

export function isBusStopInputDialogOpen() {
  return Boolean(
    document.querySelector("#stop-name-dialog")?.open ||
      document.querySelector("#photo-label-dialog")?.open
  );
}

export function shouldBusStatusUseModal(text) {
  if (!text) return false;
  if (text === "이름을 바꿨습니다.") return true;
  if (/…/.test(text) || /중입니다/.test(text)) return false;
  return true;
}

export function shouldBusStatusShowInline(text) {
  if (!text || shouldBusStatusUseModal(text)) return false;
  if (isBusStopInputDialogOpen()) return false;
  return true;
}

export function bindBusStatusDialog() {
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

export function showBusStatusModal(message) {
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

export function clearDetailInlineBusStatus() {
  const el = document.querySelector("#view-detail #bus-status");
  if (el) el.textContent = "";
}

export function setBusStatus(message) {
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
