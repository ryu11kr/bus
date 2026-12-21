/* 버스첩 — 전체 화면 사진 뷰어 (핀치 줌 · 팬 · 더블탭 · 히스토리 연동) */
import {
  captureBusPageScrollAnchor,
  lockPageForPhotoViewer,
  reinforceBusPageScrollAnchor,
  unlockPageForPhotoViewer,
} from "./modal.js";

/**
 * @param {{
 *   getActiveStop: () => any,
 *   getActivePhoto: (stop: any) => any,
 *   getStopPhotos: (stop: any) => any[],
 *   photoHasCustomLabel: (photo: any) => boolean,
 *   displayPhotoLabel: (photo: any, index: number) => string,
 *   pushPhotoViewerHistoryEntry: () => void,
 *   popPhotoViewerHistoryEntry: (savedScrollY: number) => void,
 *   consumePhotoViewerHistoryFlag: () => boolean,
 * }} deps
 */
export function bindPhotoViewer(deps) {
  const dialog = document.querySelector("#photo-viewer");
  const stage = document.querySelector("#photo-viewer-stage");
  const pan = document.querySelector("#photo-viewer-pan");
  const img = document.querySelector("#photo-viewer-img");
  const stopNameEl = document.querySelector("#photo-viewer-stop-name");
  const photoLabelEl = document.querySelector("#photo-viewer-photo-label");
  const zoomBadgeEl = document.querySelector("#photo-viewer-zoom-badge");
  const btnClose = document.querySelector("#photo-viewer-close");
  const btnFit = document.querySelector("#photo-viewer-fit");
  const btnZoomIn = document.querySelector("#photo-viewer-zoom-in");
  const btnZoomOut = document.querySelector("#photo-viewer-zoom-out");
  if (!dialog || !stage || !pan || !img) return;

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
    if (zoomBadgeEl) {
      zoomBadgeEl.textContent = `${Math.round(userZoom * 100)}%`;
    }
  }

  function setZoomFit() {
    if (!img.naturalWidth) return;
    const { w, h } = stageMetrics();
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    fitScale = Math.min(w / iw, h / ih);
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
    const stop = deps.getActiveStop();
    const photo = photoOverride || deps.getActivePhoto(stop);
    if (!stop || !photo?.photoThumb) return;
    const photos = deps.getStopPhotos(stop);
    const index = Math.max(
      0,
      photos.findIndex((p) => p.id === photo.id)
    );
    const hasLabel = deps.photoHasCustomLabel(photo);
    const label = hasLabel ? deps.displayPhotoLabel(photo, index) : "버스 번호·애칭 적기";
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
      deps.pushPhotoViewerHistoryEntry();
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
    const syncHistory = deps.consumePhotoViewerHistoryFlag();
    dialog.close();
    if (syncHistory) {
      deps.popPhotoViewerHistoryEntry(savedScrollY);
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
      /* ignore */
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
