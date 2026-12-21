/* 버스첩 — 정류장 · 사진 상태 관리 · 로컬 스냅샷 저장/마이그레이션 */
import { queueBusPageScrollRestore, readBusDocumentScrollY, setBusStatus } from "./modal.js";

export const BUS_STORAGE_KEY = "bus-stops-v2";

/** @type {any[]} */
let busStops = [];
/** @type {string | null} */
let activeStopId = null;
/** @type {string | null} */
let activePhotoId = null;
/** @type {any | null} */
let linkViewStop = null;
/** @type {string | null} */
let lastStateUpdatedAt = null;
/** @type {Promise<unknown> | null} */
let persistBusStateQueue = null;

export function getBusStops() {
  return busStops;
}

export function setBusStops(stops) {
  busStops = Array.isArray(stops) ? stops : [];
}

export function getActiveStopId() {
  return activeStopId;
}

export function setActiveStopId(id) {
  activeStopId = id || null;
}

export function getActivePhotoId() {
  return activePhotoId;
}

export function setActivePhotoId(id) {
  activePhotoId = id || null;
}

export function getLinkViewStop() {
  return linkViewStop;
}

export function setLinkViewStop(stop) {
  linkViewStop = stop || null;
}

export function isBusLinkShareView() {
  return Boolean(linkViewStop);
}

export function getActiveStop() {
  if (linkViewStop) return linkViewStop;
  return busStops.find((s) => s.id === activeStopId) || null;
}

export function newStopId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `stop-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function getStopPhotos(stop) {
  return window.BusStopPhotos?.getStopPhotos(stop) || [];
}

export function normalizeStopPhotos(stop) {
  if (window.BusStopPhotos?.normalizeStopPhotos) {
    return window.BusStopPhotos.normalizeStopPhotos(stop);
  }
  return stop;
}

export function maxPhotosPerStop() {
  return window.BusStopPhotos?.MAX_PHOTOS_PER_STOP ?? 12;
}

export function getActivePhoto(stop) {
  const photos = getStopPhotos(stop);
  if (!photos.length) return null;
  if (activePhotoId) {
    const hit = photos.find((p) => p.id === activePhotoId);
    if (hit) return hit;
  }
  return photos[photos.length - 1];
}

export function getStopCoverThumb(stop) {
  const photos = getStopPhotos(stop);
  const p = photos[photos.length - 1] || photos[0];
  return p?.photoThumb || (typeof stop.photoThumb === "string" ? stop.photoThumb : "");
}

export function photoFromDraft(draft, label) {
  return {
    id: newStopId(),
    photoThumb: draft.photoThumb,
    label: typeof label === "string" ? label.trim() : "",
    ocrText: "",
    sections: [],
    updatedAt: new Date().toISOString(),
  };
}

export function displayPhotoLabel(photo, index) {
  if (window.BusStopPhotos?.displayPhotoLabel) {
    return window.BusStopPhotos.displayPhotoLabel(photo, index);
  }
  const t = typeof photo?.label === "string" ? photo.label.trim() : "";
  return t || `사진 ${index + 1}`;
}

export function photoHasCustomLabel(photo) {
  return Boolean(typeof photo?.label === "string" && photo.label.trim());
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
    /* ignore */
  }
}

export async function loadBusStateAsync() {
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
export function loadBusState() {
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

export function readPersistedStateUpdatedAt() {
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
  localStorage.setItem(BUS_STORAGE_KEY, JSON.stringify(payload));
}

/** @param {{ listOrderChanged?: boolean }} [opts] */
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

/** @param {{ listOrderChanged?: boolean }} [opts] */
export function saveBusState(opts = {}) {
  const run = () => persistBusStateToStore(opts);
  persistBusStateQueue = (persistBusStateQueue || Promise.resolve()).then(run);
  persistBusStateQueue.catch((error) => console.error(error));
  return true;
}

export function normalizeBusStopsFromCloud(stops) {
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

/**
 * cloud-sync.js 가 기대하는 window.* 브리지 등록
 * @param {{
 *   showListView: (opts?: any) => void,
 *   renderStopList: () => void,
 *   renderStopDetail: (stopId: string, opts?: any) => void,
 *   updateHomeIntroChrome: () => void,
 *   notifyBusStopsChanged: () => void,
 * }} ui
 */
export function registerStopStoreBridges(ui) {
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
    ui.showListView({ replaceRoute: true });
    ui.renderStopList();
    ui.updateHomeIntroChrome();
    ui.notifyBusStopsChanged();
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
    ui.renderStopList();
    if (activeStopId) {
      const still = busStops.find((s) => s.id === activeStopId);
      if (still) ui.renderStopDetail(activeStopId);
      else {
        activeStopId = null;
        ui.showListView({ replaceRoute: true });
      }
    }
    return true;
  };

  window.busAppFlushLocalState = function busAppFlushLocalState() {
    if (!persistBusStateQueue) return Promise.resolve(true);
    return persistBusStateQueue.then(() => true).catch(() => false);
  };
}
