#!/usr/bin/env node
/**
 * Expo Application Version Manager (Updating vs. Replacing Build Modes)
 *
 * Supports BOTH:
 *  1. EAS Remote Version Management (`eas.json` `"appVersionSource": "remote"`, as used in `Mobile` / Joyo):
 *     - `Updating = true` : bumps `expo.version` in `app.config.js` / `app.json` (which also advances
 *       `runtimeVersion` when `runtimeVersion.policy === "appVersion"`), while EAS auto-increments
 *       remote `android.versionCode` and `ios.buildNumber`.
 *     - `Replacing = false`: keeps `expo.version` unchanged (e.g. when re-submitting the same store
 *       version after an Apple review rejection).
 *  2. Local Version Management (`app.json` / `app.config.*` with local `versionCode` & `buildNumber`):
 *     - `Updating = true` : bumps `expo.version`, `expo.android.versionCode`, and `expo.ios.buildNumber`.
 *     - `Replacing = false`: keeps all three unchanged.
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
  const parts = str.split(".");
  const last = parts[parts.length - 1];
  if (/^\d+$/.test(last)) {
    parts[parts.length - 1] = String(Number.parseInt(last, 10) + 1);
    return parts.join(".");
  }
  return `${str}.1`;
}

export function inspectEasVersionConfig(repoDir) {
  const easPath = join(resolve(repoDir), "eas.json");
  if (!existsSync(easPath)) {
    return { appVersionSource: "local", profiles: ["production", "preview", "development"] };
  }
  try {
    const parsed = JSON.parse(readFileSync(easPath, "utf8"));
    const profiles = Object.keys(parsed.build || {});
    const sorted =
      profiles.length > 0
        ? profiles.sort((a, b) => (a === "production" ? -1 : b === "production" ? 1 : 0))
        : ["production", "preview", "development"];
    return {
      appVersionSource: parsed.cli?.appVersionSource || "local",
      profiles: sorted,
    };
  } catch {
    return { appVersionSource: "local", profiles: ["production", "preview", "development"] };
  }
}

export function listEasBuildProfiles(repoDir) {
  return inspectEasVersionConfig(repoDir).profiles;
}

export function readCurrentExpoVersions(repoDir) {
  const resolvedDir = resolve(repoDir);
  const easCfg = inspectEasVersionConfig(resolvedDir);
  const appJsonPath = join(resolvedDir, "app.json");

  if (existsSync(appJsonPath)) {
    const raw = readFileSync(appJsonPath, "utf8");
    const parsed = JSON.parse(raw);
    const root = parsed.expo ? parsed.expo : parsed;
    return {
      configFile: "app.json",
      appVersionSource: easCfg.appVersionSource,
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
      const directNameMatch = content.match(/name\s*:\s*["']([^"']+)["']/);
      const ternaryNameMatch = content.match(/name\s*:[^\n,]*?:\s*["']([^"']+)["']/);
      const slugMatch = content.match(/slug\s*:\s*["']([^"']+)["']/);
      const baseName = directNameMatch?.[1] || ternaryNameMatch?.[1] || slugMatch?.[1] || "Expo App";
      const appName =
        slugMatch?.[1] && baseName !== slugMatch[1]
          ? `${baseName} (${slugMatch[1]})`
          : baseName;

      return {
        configFile: candidate,
        appVersionSource: easCfg.appVersionSource,
        appName,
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
    syncPackageJson = false,
    dryRun = false,
  } = {}
) {
  const resolvedDir = resolve(repoDir);
  const current = readCurrentExpoVersions(resolvedDir);
  const isRemoteEas = current.appVersionSource === "remote";

  if (!updating) {
    return {
      mode: "replacing",
      changed: false,
      dryRun,
      appVersionSource: current.appVersionSource,
      configFile: current.configFile,
      appName: current.appName,
      before: {
        version: current.version,
        androidVersionCode: isRemoteEas ? "EAS-remote" : current.androidVersionCode,
        iosBuildNumber: isRemoteEas ? "EAS-remote" : current.iosBuildNumber,
      },
      after: {
        version: current.version,
        androidVersionCode: isRemoteEas ? "EAS-remote" : current.androidVersionCode,
        iosBuildNumber: isRemoteEas ? "EAS-remote" : current.iosBuildNumber,
      },
    };
  }

  const nextVersion = bumpSemver(current.version, semverLevel);
  const bumpAndroid = platforms.includes("android") || platforms.includes("all");
  const bumpIos = platforms.includes("ios") || platforms.includes("all");

  const nextAndroidVersionCode = isRemoteEas
    ? "EAS-remote (autoIncrement)"
    : bumpAndroid
      ? current.androidVersionCode + 1
      : current.androidVersionCode;
  const nextIosBuildNumber = isRemoteEas
    ? "EAS-remote (autoIncrement)"
    : bumpIos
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
      if (!isRemoteEas && bumpAndroid) {
        target.android = target.android || {};
        target.android.versionCode = nextAndroidVersionCode;
      }
      if (!isRemoteEas && bumpIos) {
        target.ios = target.ios || {};
        target.ios.buildNumber = nextIosBuildNumber;
      }

      writeFileSync(configPath, `${JSON.stringify(parsed, null, indent)}\n`, "utf8");
    } else {
      let content = readFileSync(configPath, "utf8");
      content = content.replace(
        /(version\s*:\s*["'])([^"']+)(["'])/,
        `$1${nextVersion}$3`
      );
      if (!isRemoteEas && bumpAndroid && /versionCode\s*:\s*\d+/.test(content)) {
        content = content.replace(
          /(versionCode\s*:\s*)(\d+)/,
          `$1${nextAndroidVersionCode}`
        );
      }
      if (!isRemoteEas && bumpIos && /buildNumber\s*:\s*["'][^"']+["']/.test(content)) {
        content = content.replace(
          /(buildNumber\s*:\s*["'])([^"']+)(["'])/,
          `$1${nextIosBuildNumber}$3`
        );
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
    appVersionSource: current.appVersionSource,
    configFile: current.configFile,
    appName: current.appName,
    platforms,
    before: {
      version: current.version,
      androidVersionCode: isRemoteEas ? "EAS-remote" : current.androidVersionCode,
      iosBuildNumber: isRemoteEas ? "EAS-remote" : current.iosBuildNumber,
    },
    after: {
      version: nextVersion,
      androidVersionCode: nextAndroidVersionCode,
      iosBuildNumber: nextIosBuildNumber,
    },
  };
}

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
      if (asJson) {
        console.log(JSON.stringify(info, null, 2));
      } else if (info.appVersionSource === "remote") {
        console.log(
          `${info.appName} v${info.version} (${info.configFile} · Android versionCode & iOS buildNumber managed via EAS remote)`
        );
      } else {
        console.log(
          `${info.appName} v${info.version} (Android versionCode=${info.androidVersionCode}, iOS buildNumber=${info.iosBuildNumber})`
        );
      }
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
        `Mode: REPLACING — Kept version ${res.after.version} (versionCode/buildNumber: ${res.after.androidVersionCode})`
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
