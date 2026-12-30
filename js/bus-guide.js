/* 버스첩 — 서비스 안내 · 기기 초기화 · 앱 공유 화면 컨트롤러 */
import { shareAppPublicLink } from "./link-share.js";
import { setBusStatus, syncBusFormModalScrollLock } from "./modal.js";
import {
  setActivePhotoId,
  setActiveStopId,
  setBusStops,
  setLinkViewStop,
} from "./stop-store.js";

/** @type {{
 *   showListView: (opts?: object) => void,
 *   showAppShareView: (opts?: object) => void,
 *   showServiceGuideView: (opts?: object) => void,
 *   goBackOrList: () => void,
 *   renderStopList: () => void,
 *   updateHomeIntroChrome: () => void,
 *   notifyBusStopsChanged: () => void,
 *   clearActiveLinkShareToken: () => void,
 *   getPwaConfig: () => object | null,
 * } | null} */
let guideDeps = null;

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
  guideDeps?.clearActiveLinkShareToken();
  guideDeps?.showListView({ replaceRoute: true });
  guideDeps?.renderStopList();
  guideDeps?.updateHomeIntroChrome();
  guideDeps?.notifyBusStopsChanged();
  setBusStatus("이 기기의 모든 데이터를 초기화했습니다.");
}

export function bindServiceGuideUi(deps) {
  guideDeps = deps;

  document.querySelector("#service-guide-btn")?.addEventListener("click", () => {
    deps.showServiceGuideView();
  });
  document.querySelector("#btn-back-from-service-guide")?.addEventListener("click", () => {
    deps.goBackOrList();
  });
  document.querySelector("#btn-back-from-service-guide-top")?.addEventListener("click", () => {
    deps.goBackOrList();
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

export function bindAppShareUi(deps) {
  guideDeps = deps;

  document.querySelector("#app-share-btn")?.addEventListener("click", () => {
    deps.showAppShareView();
  });
  document.querySelector("#app-share-url-btn")?.addEventListener("click", () => {
    shareAppPublicLink(deps.getPwaConfig()).catch(() => {});
  });
  document.querySelector("#btn-back-from-app-share")?.addEventListener("click", () => {
    deps.goBackOrList();
  });
}
