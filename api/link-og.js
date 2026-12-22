/** GET ?token= — 카톡·SNS 스크랩용 HTML (og:title = 버스첩 - 정류장명 - 애칭) */

import { getAdminClient } from "./_lib/admin.js";
import { LINK_SHARE_BRAND, buildLinkShareCaption } from "./_lib/linkShareCaption.js";
import { sanitizeStopForLink } from "./_lib/linkStopPayload.js";

const PUBLIC_ORIGIN = "https://bus.uxpwa.com";
const OG_IMAGE = `${PUBLIC_ORIGIN}/og-banner.jpg?v=3`;

function escapeHtml(raw) {
  return String(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  if (req.method !== "GET") {
    return res.status(405).send("GET only");
  }

  const token = String(req.query?.token || "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(token)) {
    return res.status(400).send("invalid token");
  }

  const admin = await getAdminClient();
  if (!admin) {
    return res.status(503).send("not configured");
  }

  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("bus_link_shares")
    .select("stop_name, payload, expires_at")
    .eq("token", token)
    .gt("expires_at", now)
    .maybeSingle();

  if (error || !data?.payload) {
    return res.status(404).send("not found");
  }

  const stop = sanitizeStopForLink(data.payload);
  const stored =
    typeof data.stop_name === "string" && data.stop_name.trim() ? data.stop_name.trim() : "";
  const title =
    stored.startsWith(`${LINK_SHARE_BRAND} - `) && stored
      ? stored
      : stop
        ? buildLinkShareCaption(stop)
        : stored || LINK_SHARE_BRAND;
  const pageUrl = `${PUBLIC_ORIGIN}/l/${token}`;
  const safeTitle = escapeHtml(title);
  const safeUrl = escapeHtml(pageUrl);

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=600, s-maxage=3600");

  res.status(200).send(`<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <meta property="og:type" content="website" />
  <meta property="og:locale" content="ko_KR" />
  <meta property="og:title" content="${safeTitle}" />
  <meta property="og:url" content="${safeUrl}" />
  <meta property="og:image" content="${OG_IMAGE}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="버스첩 — 내 정류장 버스시간표" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${safeTitle}" />
  <meta name="twitter:image" content="${OG_IMAGE}" />
  <link rel="canonical" href="${safeUrl}" />
</head>
<body>
  <p><a href="${safeUrl}">${safeTitle}</a> — 링크를 눌러 주세요.</p>
</body>
</html>`);
}