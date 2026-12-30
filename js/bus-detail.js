/* 버스첩 — 정류장 상세 화면 렌더링 및 읽기전용 상태 관리 */
import { commitBusRoute, showDetailView, showListView } from "./bus-history.js";
import { setBusStatus } from "./modal.js";
import { formatPhotoDateTime } from "./photo-processor.js";
import {
  displayPhotoLabel,
  getActivePhotoId,
  getBusStops,
  getLinkViewStop,
  getStopPhotos,
  photoHasCustomLabel,
  setActivePhotoId,
  setActiveStopId,
  setLinkViewStop,
} from "./stop-store.js";

/** @type {{
 *   onRenamePhoto: (photoId: string, currentLabel: string) => void,
 *   onReplacePhoto: (stop: object, photoId: string) => void,
 *   onDeletePhoto: (stop: object, photoId: string) => void,
 * } | null} */
let detailDeps = null;

export function initBusDetailDeps(deps) {
  detailDeps = deps;
}

export function isBusLinkShareView() {
  if (getLinkViewStop()) return true;
  const route =
    typeof window.busRoutes?.parse === "function" ? window.busRoutes.parse() : null;
  return route?.view === "link";
}

export function syncDetailReadOnly(readOnly) {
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

export function createDetailTileButton(labelHtml, opts = {}) {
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

export function renderStopDetail(stopId, opts = {}) {
  const stop = getBusStops().find((s) => s.id === stopId);
  if (!stop) {
    showListView({ replaceRoute: true });
    return;
  }
  setLinkViewStop(null);
  renderStopDetailForStop(stop, { ...opts, stopId });
}

export function renderStopDetailForStop(stop, opts = {}) {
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
          onClick: () => detailDeps?.onRenamePhoto(p.id, p.label || ""),
        });

        const btnReplace = createDetailTileButton("이 사진<br />다시 찍기", {
          icon: "camera",
          onClick: () => detailDeps?.onReplacePhoto(stop, p.id),
        });

        const btnDeletePhoto = createDetailTileButton("이 사진<br />삭제", {
          icon: "trash",
          danger: true,
          className: "detail-tile-btn--span",
          onClick: () => detailDeps?.onDeletePhoto(stop, p.id),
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
