#!/usr/bin/env node
/**
 * Expo Application Version Manager (Updating vs. Replacing Build Modes)
 *
 * Why this matters:
 *  • Google Play Store REJECTS any Android AAB/APK upload whose `android.versionCode`
 *    is equal to or lower than an existing track build.
 *  • Apple App Store Connect sometimes rejects a submission for metadata/entitlements
 *    where you want to REPLACE the binary for the same marketing version (`Replacing = false`),
 *    or requires incrementing `ios.buildNumber` when uploading a new build (`Updating = true`).
 *
 * Modes:
 *  • `mode = "updating"` (default = true):
 *      - Bumps `expo.version` (patch by default: `1.2.3` -> `1.2.4`, or `minor` / `major` / `none`)
 *      - Increments `expo.android.versionCode` (`N` -> `N + 1`, integer)
 *      - Increments `expo.ios.buildNumber` (`"N"` -> `"N+1"`, string)
 *      - Optionally syncs `package.json#version` if present
 *  • `mode = "replacing"` (`Updating = false`):
 *      - Leaves `expo.version`, `android.versionCode`, and `ios.buildNumber` unchanged!
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function bumpSemver(versionStr = "1.0.0", level = "patch") {
  if (level === "none") return versionStr;
  const match = String(versionStr).trim().match(/^(\d+)\.(\d+)\.(\d+)(.*)$/);
  if (!match) {
    return versionStr;
  }
  let major = Number.parseInt(match[1], 10);
  let minor = Number.parseInt(match[2], 10);
  let patch = Number.parseInt(match[3], 10);
  const suffix = match[4] || "";

  if (level === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (level === "minor") {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }
  return `${major}.${minor}.${patch}${suffix}`;
}

export function bumpIosBuildNumber(current) {
  if (current === undefined || current === null || current === "") {
    return "2";
  }
  const str = String(current).trim();
  if (/^\d+$/.test(str)) {
    return String(Number.parseInt(str, 10) + 1);
  }
  // Dotted build numbers like "1.0.4" -> "1.0.5"
  const parts = str.split(".");
  const last = parts[parts.length - 1];
  if (/^\d+$/.test(last)) {
    parts[parts.length - 1] = String(Number.parseInt(last, 10) + 1);
    return parts.join(".");
  }
  return `${str}.1`;
}

export function readCurrentExpoVersions(repoDir) {
  const resolvedDir = resolve(repoDir);
  const appJsonPath = join(resolvedDir, "app.json");

  if (existsSync(appJsonPath)) {
    const raw = readFileSync(appJsonPath, "utf8");
    const parsed = JSON.parse(raw);
    const root = parsed.expo ? parsed.expo : parsed;
    return {
      configFile: "app.json",
      appName: root.name || root.slug || "Expo App",
      version: root.version || "1.0.0",
      androidVersionCode:
        typeof root.android?.versionCode === "number" ? root.android.versionCode : 1,
      iosBuildNumber: root.ios?.buildNumber ? String(root.ios.buildNumber) : "1",
    };
  }

  for (const candidate of ["app.config.ts", "app.config.js", "app.config.mjs"]) {
    const full = join(resolvedDir, candidate);
    if (existsSync(full)) {
      const content = readFileSync(full, "utf8");
      const verMatch = content.match(/version\s*:\s*["']([^"']+)["']/);
      const vcMatch = content.match(/versionCode\s*:\s*(\d+)/);
      const bnMatch = content.match(/buildNumber\s*:\s*["']([^"']+)["']/);
      const nameMatch = content.match(/name\s*:\s*["']([^"']+)["']/);
      return {
        configFile: candidate,
        appName: nameMatch ? nameMatch[1] : "Expo App",
        version: verMatch ? verMatch[1] : "1.0.0",
        androidVersionCode: vcMatch ? Number.parseInt(vcMatch[1], 10) : 1,
        iosBuildNumber: bnMatch ? bnMatch[1] : "1",
      };
    }
  }

  throw new Error(
    `No app.json or app.config.(js|ts) found in ${resolvedDir}. Run inside an Expo project or pass --repo <path>.`
  );
}

/**
 * Apply (or preview with `dryRun: true`) version updates for Updating vs. Replacing builds.
 */
export function applyVersionStrategy(
  repoDir,
  {
    updating = true,
    semverLevel = "patch",
    platforms = ["android", "ios"],
    syncPackageJson = true,
    dryRun = false,
  } = {}
) {
  const resolvedDir = resolve(repoDir);
  const current = readCurrentExpoVersions(resolvedDir);

  if (!updating) {
    return {
      mode: "replacing",
      changed: false,
      dryRun,
      configFile: current.configFile,
      appName: current.appName,
      before: {
        version: current.version,
        androidVersionCode: current.androidVersionCode,
        iosBuildNumber: current.iosBuildNumber,
      },
      after: {
        version: current.version,
        androidVersionCode: current.androidVersionCode,
        iosBuildNumber: current.iosBuildNumber,
      },
    };
  }

  const nextVersion = bumpSemver(current.version, semverLevel);
  const bumpAndroid = platforms.includes("android") || platforms.includes("all");
  const bumpIos = platforms.includes("ios") || platforms.includes("all");

  const nextAndroidVersionCode = bumpAndroid
    ? current.androidVersionCode + 1
    : current.androidVersionCode;
  const nextIosBuildNumber = bumpIos
    ? bumpIosBuildNumber(current.iosBuildNumber)
    : current.iosBuildNumber;

  if (!dryRun) {
    const configPath = join(resolvedDir, current.configFile);
    if (current.configFile === "app.json") {
      const raw = readFileSync(configPath, "utf8");
      const indentMatch = raw.match(/^\{\r?\n(\s+)/);
      const indent = indentMatch ? indentMatch[1] : "  ";
      const parsed = JSON.parse(raw);
      const target = parsed.expo ? parsed.expo : parsed;

      target.version = nextVersion;
      if (bumpAndroid) {
        target.android = target.android || {};
        target.android.versionCode = nextAndroidVersionCode;
      }
      if (bumpIos) {
        target.ios = target.ios || {};
        target.ios.buildNumber = nextIosBuildNumber;
      }

      writeFileSync(configPath, `${JSON.stringify(parsed, null, indent)}\n`, "utf8");
    } else {
      // Safe literal replacement inside app.config.(js|ts)
      let content = readFileSync(configPath, "utf8");
      content = content.replace(
        /(version\s*:\s*["'])([^"']+)(["'])/,
        `$1${nextVersion}$3`
      );
      if (bumpAndroid) {
        if (/versionCode\s*:\s*\d+/.test(content)) {
          content = content.replace(
            /(versionCode\s*:\s*)(\d+)/,
            `$1${nextAndroidVersionCode}`
          );
        }
      }
      if (bumpIos) {
        if (/buildNumber\s*:\s*["'][^"']+["']/.test(content)) {
          content = content.replace(
            /(buildNumber\s*:\s*["'])([^"']+)(["'])/,
            `$1${nextIosBuildNumber}$3`
          );
        }
      }
      writeFileSync(configPath, content, "utf8");
    }

    const pkgPath = join(resolvedDir, "package.json");
    if (syncPackageJson && existsSync(pkgPath) && nextVersion !== current.version) {
      const pkgRaw = readFileSync(pkgPath, "utf8");
      const pkgIndent = pkgRaw.match(/^\{\r?\n(\s+)/)?.[1] || "  ";
      const pkgJson = JSON.parse(pkgRaw);
      if (pkgJson.version) {
        pkgJson.version = nextVersion;
        writeFileSync(pkgPath, `${JSON.stringify(pkgJson, null, pkgIndent)}\n`, "utf8");
      }
    }
  }

  return {
    mode: "updating",
    changed: true,
    dryRun,
    configFile: current.configFile,
    appName: current.appName,
    platforms,
    before: {
      version: current.version,
      androidVersionCode: current.androidVersionCode,
      iosBuildNumber: current.iosBuildNumber,
    },
    after: {
      version: nextVersion,
      androidVersionCode: nextAndroidVersionCode,
      iosBuildNumber: nextIosBuildNumber,
    },
  };
}

/**
 * Inspect `eas.json` to list available EAS Build profiles.
 */
export function listEasBuildProfiles(repoDir) {
  const easPath = join(resolve(repoDir), "eas.json");
  if (!existsSync(easPath)) {
    return ["production", "preview", "development"];
  }
  try {
    const parsed = JSON.parse(readFileSync(easPath, "utf8"));
    const profiles = Object.keys(parsed.build || {});
    if (profiles.length === 0) return ["production", "preview", "development"];
    // Put production first if available
    return profiles.sort((a, b) => (a === "production" ? -1 : b === "production" ? 1 : 0));
  } catch {
    return ["production", "preview", "development"];
  }
}

// CLI entrypoint:
// node src/version-manager.mjs [--repo /path] [--inspect | --updating | --replacing] [--platforms android,ios] [--bump patch|minor|major|none] [--dry-run] [--json]
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const getFlag = (name, fallback) => {
    const idx = args.indexOf(name);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
  };
  const repoDir = getFlag("--repo", process.cwd());
  const asJson = args.includes("--json");

  try {
    if (args.includes("--inspect")) {
      const info = {
        ...readCurrentExpoVersions(repoDir),
        easProfiles: listEasBuildProfiles(repoDir),
      };
      console.log(asJson ? JSON.stringify(info, null, 2) : `${info.appName} v${info.version} (Android versionCode=${info.androidVersionCode}, iOS buildNumber=${info.iosBuildNumber})`);
      process.exit(0);
    }

    const updating = !args.includes("--replacing");
    const semverLevel = getFlag("--bump", "patch");
    const platforms = getFlag("--platforms", "android,ios")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const dryRun = args.includes("--dry-run");

    const res = applyVersionStrategy(repoDir, {
      updating,
      semverLevel,
      platforms,
      dryRun,
    });

    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.mode === "replacing") {
      console.log(
        `Mode: REPLACING — Kept version ${res.after.version} (Android versionCode=${res.after.androidVersionCode}, iOS buildNumber=${res.after.iosBuildNumber})`
      );
    } else {
      console.log(
        `${dryRun ? "[DRY-RUN] " : ""}Mode: UPDATING (${res.configFile}) — ` +
          `version: ${res.before.version} → ${res.after.version}, ` +
          `android.versionCode: ${res.before.androidVersionCode} → ${res.after.androidVersionCode}, ` +
          `ios.buildNumber: ${res.before.iosBuildNumber} → ${res.after.iosBuildNumber}`
      );
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
