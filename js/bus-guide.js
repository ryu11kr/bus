/* 버스첩 — 앱 공유 화면 컨트롤러 */
import { shareAppPublicLink } from "./link-share.js";

export function bindAppShareUi(deps) {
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
