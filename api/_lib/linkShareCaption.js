/** 정류장 링크 공유 제목·카톡 OG — 「버스첩 - 정류장명 - 사진 애칭」 */

export const LINK_SHARE_BRAND = "버스첩";

/**
 * @param {unknown} photo
 * @param {number} index
 */
export function photoLabelForShare(photo, index) {
  const t = typeof photo?.label === "string" ? photo.label.trim() : "";
  return t || `사진 ${index + 1}`;
}

/**
 * @param {{ name: string, photos?: unknown[] }} stop
 * @param {string | null | undefined} highlightPhotoId
 */
export function buildLinkShareCaption(stop, highlightPhotoId) {
  const name = String(stop?.name || "").trim() || "정류장";
  const photos = Array.isArray(stop?.photos) ? stop.photos : [];
  if (!photos.length) return `${LINK_SHARE_BRAND} - ${name}`;

  let index = photos.length - 1;
  if (highlightPhotoId) {
    const found = photos.findIndex(
      (p) => p && typeof p === "object" && String(/** @type {{ id?: string }} */ (p).id) === highlightPhotoId
    );
    if (found >= 0) index = found;
  }
  const photo = photos[index];
  const label = photoLabelForShare(photo, index);
  return `${LINK_SHARE_BRAND} - ${name} - ${label}`;
}