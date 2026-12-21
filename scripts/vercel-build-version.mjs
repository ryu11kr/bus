import { readFileSync, writeFileSync } from "node:fs";

const sha = process.env.VERCEL_GIT_COMMIT_SHA || "";

// version.json 의 build 번호는 Sync-ShellVersion 이 관리하는 단일 소스를 유지한다.
let existingVersion = null;
try {
  existingVersion = JSON.parse(readFileSync("version.json", "utf8"));
} catch {
  // ignore
}

if (!existingVersion || !Number.isInteger(Number(existingVersion.build)) || Number(existingVersion.build) <= 0) {
  let cachePrefix = "bus-timetable";
  try {
    const cfg = JSON.parse(readFileSync("pwa.config.json", "utf8"));
    if (cfg.cachePrefix) cachePrefix = cfg.cachePrefix;
  } catch {
    // ignore
  }
  const fallbackBuild = 1;
  const payload = {
    build: fallbackBuild,
    cacheName: `${cachePrefix}-${fallbackBuild}`,
    label: `빌드 ${fallbackBuild}`,
    updatedAt: new Date().toISOString(),
    ...(sha ? { commitSha: sha } : {}),
  };
  writeFileSync("version.json", `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`version.json → fallback build ${fallbackBuild}`);
} else {
  console.log(`version.json → keep build ${existingVersion.build}`);
}

const supabaseUrl = (process.env.SUPABASE_URL || "").trim();
const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY || "").trim();
const syncRuntime = {
  configured: Boolean(supabaseUrl && supabaseAnonKey),
  supabaseUrl: supabaseUrl || null,
  supabaseAnonKey: supabaseAnonKey || null,
  builtAt: new Date().toISOString(),
};
writeFileSync(
  "cloud-sync.runtime.json",
  `${JSON.stringify(syncRuntime, null, 2)}\n`
);
console.log(
  `cloud-sync.runtime.json → configured ${syncRuntime.configured ? "yes" : "no"}`
);
