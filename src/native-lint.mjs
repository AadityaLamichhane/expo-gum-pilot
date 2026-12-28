#!/usr/bin/env node
/**
 * Deterministic Expo / React Native Native-Change Linter
 *
 * Combines two deterministic verification layers between `baseRef` (default HEAD)
 * and `targetRef` (default upstream/development):
 *
 * Layer 1 — Static Git-Object Native Surface Diff (works IMMEDIATELY after `git fetch`
 *           before merging or running `npm install`):
 *   • `package.json`: Core SDK changes (`expo`, `react-native`, `expo-modules-core`, etc.)
 *     and added/removed/version-bumped native dependencies (checked against `node_modules`
 *     native artifacts: `expo-module.config.json`, `*.podspec`, `react-native.config.js`,
 *     `android/build.gradle`, `ios/`, `codegenConfig`, plus a curated RN/Expo native-module
 *     rule matrix).
 *   • `app.json` / `app.config.*`: Native-baked Expo config keys (`plugins`, `sdkVersion`,
 *     `runtimeVersion`, `newArchEnabled`, `scheme`, `ios.bundleIdentifier`, `ios.entitlements`,
 *     `ios.infoPlist`, `android.package`, `android.permissions`, `android.intentFilters`,
 *     `icon`, `splash`, `notification`, plus `expo.version` when `runtimeVersion.policy === "appVersion"`).
 *   • Bare / Prebuild Native Trees & Build Hooks: `ios/**`, `android/**`, `patches/**`
 *     (`patch-package`), `eas.json` native build profile fields, `Podfile*`, `gradle.properties`,
 *     and `babel.config.*` / `metro.config.*` native transform plugins.
 *
 * Layer 2 — `@expo/fingerprint` Runtime Hash Comparison (when `@expo/fingerprint` or `expo`
 *           is installed in `node_modules` and `--skip-fingerprint` is not set):
 *   • Computes the official Expo deterministic native fingerprint hash on `baseRef` vs a
 *     temporary read-only `git worktree` of `targetRef` and reports exact fingerprint diffs.
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runGit } from "./git-upstream.mjs";

const CORE_NATIVE_SDKS = new Set([
  "expo",
  "react-native",
  "expo-modules-core",
  "expo-dev-client",
  "expo-updates",
  "@expo/metro-runtime",
  "react-native-tvos",
  "react-native-macos",
  "react-native-windows",
]);

// Packages whose names start with `expo-` or `@react-native` or `react-native-`
// that are ACTUALLY pure JavaScript (do NOT alter native binary ABI by themselves).
const PURE_JS_ALLOWLIST = new Set([
  "expo-status-bar",
  "@expo/vector-icons",
  "@react-navigation/native",
  "@react-navigation/native-stack",
  "@react-navigation/stack",
  "@react-navigation/bottom-tabs",
  "@react-navigation/material-top-tabs",
  "@react-navigation/drawer",
  "@react-navigation/elements",
  "@react-navigation/core",
  "@react-navigation/routers",
  "react-native-url-polyfill",
  "react-native-uuid",
  "react-native-dotenv",
  "react-native-calendars",
  "react-native-gifted-chat",
  "react-native-parsed-text",
  "react-native-keyboard-aware-scroll-view",
  "react-native-Toast-message",
  "react-native-toast-message",
  "react-native-paper",
  "react-native-elements",
  "@rneui/base",
  "@rneui/themed",
  "nativewind",
  "twrnc",
  "zod",
  "axios",
  "lodash",
  "dayjs",
  "date-fns",
  "zustand",
  "jotai",
  "redux",
  "@reduxjs/toolkit",
  "react-redux",
  "tanstack/react-query",
  "@tanstack/react-query",
  "clsx",
  "tailwind-merge",
  "class-variance-authority",
  "react-hook-form",
  "@hookform/resolvers",
  "socket.io-client",
  "xlsx",
  "undici",
  "@ishubhamx/panchangam-js",
  "@legendapp/list",
  "@rn-primitives/dialog",
  "@rn-primitives/slot",
  "react-native-element-dropdown",
  "react-native-bundle-visualizer",
  "@expo-google-fonts/inter",
  "@expo-google-fonts/playfair-display",
  "lucide-react-native", // JS components (requires peer react-native-svg)
]);

// Packages without `expo-*` / `react-native-*` prefix that DO include native code or config plugins.
const KNOWN_NATIVE_PACKAGES = new Set([
  "@shopify/react-native-skia",
  "@shopify/flash-list",
  "@sentry/react-native",
  "@stripe/stripe-react-native",
  "@rnmapbox/maps",
  "@notifee/react-native",
  "@invertase/react-native-firebase",
  "lottie-react-native",
  "victory-native",
  "sonner-native",
  "burnt",
  "zeego",
  "@op-engineering/op-sqlite",
  "watermelondb",
  "@nozbe/watermelondb",
  "realm",
  "@realm/react",
  "onnxruntime-react-native",
  "expo-build-properties",
]);

const KNOWN_NATIVE_PATTERNS = [
  /^expo-[a-z0-9-]+$/i,
  /^@expo\/(?!vector-icons$|config-plugins$|config$|plist$|json-file$)[a-z0-9-]+$/i,
  /^react-native-[a-z0-9-]+$/i,
  /^@react-native(-[a-z0-9-]+)?\/[a-z0-9-]+$/i,
  /^@shopify\/react-native-/i,
  /^@react-native-firebase\//i,
  /^@gorhom\/bottom-sheet$/i, // tight Reanimated/GestureHandler native worklet coupling
];

const NATIVE_EXPO_TOP_KEYS = [
  "plugins",
  "sdkVersion",
  "runtimeVersion",
  "newArchEnabled",
  "scheme",
  "orientation",
  "icon",
  "splash",
  "notification",
  "backgroundColor",
  "primaryColor",
  "userInterfaceStyle",
];

const NATIVE_EXPO_IOS_KEYS = [
  "bundleIdentifier",
  "infoPlist",
  "entitlements",
  "associatedDomains",
  "usesAppleSignIn",
  "usesIcloudStorage",
  "googleServicesFile",
  "config",
  "privacyManifests",
  "supportsTablet",
  "requireFullScreen",
  "backgroundColor",
  "splash",
  "icon",
];

const NATIVE_EXPO_ANDROID_KEYS = [
  "package",
  "permissions",
  "blockedPermissions",
  "intentFilters",
  "googleServicesFile",
  "config",
  "softwareKeyboardLayoutMode",
  "adaptiveIcon",
  "splash",
  "icon",
  "allowBackup",
  "edgeToEdgeEnabled",
];

function readJsonAtRef(repoDir, ref, relPath) {
  const raw = runGit(repoDir, ["show", `${ref}:${relPath}`], { allowFail: true });
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Inspect `node_modules/<pkgName>` when present to deterministically verify native artifacts.
 */
export function inspectInstalledPackageNativeMarkers(repoDir, pkgName) {
  const pkgDir = join(repoDir, "node_modules", ...pkgName.split("/"));
  if (!existsSync(pkgDir)) return null;

  const markers = [];
  if (existsSync(join(pkgDir, "expo-module.config.json"))) {
    markers.push("expo-module.config.json");
  }
  if (
    existsSync(join(pkgDir, "react-native.config.js")) ||
    existsSync(join(pkgDir, "react-native.config.cjs"))
  ) {
    markers.push("react-native.config.js");
  }
  if (existsSync(join(pkgDir, "android", "build.gradle")) || existsSync(join(pkgDir, "android", "build.gradle.kts"))) {
    markers.push("android/build.gradle");
  }
  if (existsSync(join(pkgDir, "ios"))) {
    markers.push("ios/");
  }
  if (existsSync(join(pkgDir, "cpp")) || existsSync(join(pkgDir, "CMakeLists.txt"))) {
    markers.push("C++/JSI native code");
  }
  if (existsSync(join(pkgDir, "app.plugin.js"))) {
    markers.push("app.plugin.js (Expo config plugin)");
  }

  try {
    const entries = readdirSync(pkgDir);
    if (entries.some((e) => e.endsWith(".podspec"))) {
      markers.push("*.podspec");
    }
  } catch {
    // ignore
  }

  try {
    const pkgJson = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    if (pkgJson.codegenConfig) {
      markers.push("codegenConfig (TurboModule/Fabric)");
    }
  } catch {
    // ignore
  }

  return {
    installed: true,
    isNative: markers.length > 0,
    markers,
  };
}

/**
 * Classify whether a dependency affects the native binary runtime.
 */
export function classifyPackageNativeImpact(repoDir, pkgName) {
  if (CORE_NATIVE_SDKS.has(pkgName)) {
    return {
      classification: "core-native-sdk",
      isNative: true,
      reason: "Core Expo / React Native runtime SDK (changes native binary ABI)",
    };
  }

  const installedInfo = inspectInstalledPackageNativeMarkers(repoDir, pkgName);
  if (installedInfo) {
    if (installedInfo.isNative) {
      return {
        classification: "installed-native-module",
        isNative: true,
        reason: `Contains native code (${installedInfo.markers.join(", ")})`,
      };
    }
    if (PURE_JS_ALLOWLIST.has(pkgName)) {
      return {
        classification: "pure-js",
        isNative: false,
        reason: "Verified pure JS package (no native dirs, podspecs, or config plugins)",
      };
    }
    return {
      classification: "installed-js-only",
      isNative: false,
      reason: "Installed in node_modules with zero native artifacts",
    };
  }

  if (PURE_JS_ALLOWLIST.has(pkgName)) {
    return {
      classification: "pure-js",
      isNative: false,
      reason: "Known pure-JS library",
    };
  }

  if (
    KNOWN_NATIVE_PACKAGES.has(pkgName) ||
    KNOWN_NATIVE_PATTERNS.some((re) => re.test(pkgName))
  ) {
    return {
      classification: "known-native-module",
      isNative: true,
      reason: "Matches Expo / React Native native module or config-plugin package",
    };
  }

  return {
    classification: "unverified-new-package",
    isNative: false,
    needsInstallCheck: true,
    reason:
      "Not yet installed locally and no standard native prefix — verify after `npm install` with @expo/fingerprint",
  };
}

function stableJson(val) {
  return JSON.stringify(val ?? null);
}

/**
 * Diff `package.json` dependencies between `baseRef` and `targetRef`.
 */
function analyzePackageJsonChanges(repoDir, baseRef, targetRef) {
  const basePkg = readJsonAtRef(repoDir, baseRef, "package.json");
  const targetPkg = readJsonAtRef(repoDir, targetRef, "package.json");
  const findings = [];
  const jsOnlyChanges = [];

  if (!basePkg || !targetPkg) {
    return { findings, jsOnlyChanges };
  }

  const baseDeps = {
    ...(basePkg.dependencies || {}),
  };
  const targetDeps = {
    ...(targetPkg.dependencies || {}),
  };

  // Also watch native config plugins placed in devDependencies
  for (const [k, v] of Object.entries(basePkg.devDependencies || {})) {
    if (k.includes("expo-build-properties") || k.includes("sentry") || k.startsWith("expo-")) {
      baseDeps[k] = v;
    }
  }
  for (const [k, v] of Object.entries(targetPkg.devDependencies || {})) {
    if (k.includes("expo-build-properties") || k.includes("sentry") || k.startsWith("expo-")) {
      targetDeps[k] = v;
    }
  }

  const allNames = new Set([...Object.keys(baseDeps), ...Object.keys(targetDeps)]);
  for (const pkg of [...allNames].sort()) {
    const beforeVer = baseDeps[pkg];
    const afterVer = targetDeps[pkg];
    if (beforeVer === afterVer) continue;

    const changeType = !beforeVer ? "added" : !afterVer ? "removed" : "version-changed";
    const impact = classifyPackageNativeImpact(repoDir, pkg);

    if (impact.isNative) {
      findings.push({
        severity: impact.classification === "core-native-sdk" ? "CRITICAL" : "BREAKING_NATIVE",
        category: "package.json",
        rule:
          impact.classification === "core-native-sdk"
            ? "NATIVE_CORE_SDK_CHANGED"
            : `NATIVE_PACKAGE_${changeType.toUpperCase().replace("-", "_")}`,
        subject: pkg,
        before: beforeVer || "(none)",
        after: afterVer || "(removed)",
        detail: `${pkg} ${changeType} (${beforeVer || "none"} → ${afterVer || "removed"}): ${impact.reason}. Old native binaries will crash if JS imports missing/mismatched native symbols.`,
      });
    } else if (impact.needsInstallCheck && changeType === "added") {
      findings.push({
        severity: "WARNING",
        category: "package.json",
        rule: "UNVERIFIED_ADDED_PACKAGE",
        subject: pkg,
        before: "(none)",
        after: afterVer,
        detail: `New package '${pkg}@${afterVer}' added. ${impact.reason}.`,
      });
    } else {
      jsOnlyChanges.push({
        pkg,
        changeType,
        before: beforeVer || "(none)",
        after: afterVer || "(removed)",
        reason: impact.reason,
      });
    }
  }

  return { findings, jsOnlyChanges };
}

/**
 * Diff `app.json` native-baked configuration keys between `baseRef` and `targetRef`.
 */
function analyzeExpoConfigChanges(repoDir, baseRef, targetRef, changedFiles) {
  const findings = [];

  for (const dynFile of ["app.config.js", "app.config.ts", "app.config.mjs", "app.config.cjs"]) {
    if (changedFiles.includes(dynFile)) {
      findings.push({
        severity: "BREAKING_NATIVE",
        category: "expo-config",
        rule: "DYNAMIC_APP_CONFIG_CHANGED",
        subject: dynFile,
        detail: `${dynFile} changed between ${baseRef} and ${targetRef}. Dynamic Expo config edits can alter native plugins, entitlements, or permissions.`,
      });
    }
  }

  const baseAppJson = readJsonAtRef(repoDir, baseRef, "app.json");
  const targetAppJson = readJsonAtRef(repoDir, targetRef, "app.json");
  if (!baseAppJson || !targetAppJson) {
    return findings;
  }

  const baseExpo = baseAppJson.expo || baseAppJson;
  const targetExpo = targetAppJson.expo || targetAppJson;

  for (const key of NATIVE_EXPO_TOP_KEYS) {
    if (stableJson(baseExpo[key]) !== stableJson(targetExpo[key])) {
      findings.push({
        severity: "BREAKING_NATIVE",
        category: "app.json",
        rule: "EXPO_NATIVE_CONFIG_CHANGED",
        subject: `expo.${key}`,
        before: stableJson(baseExpo[key]),
        after: stableJson(targetExpo[key]),
        detail: `expo.${key} changed in app.json — baked into native iOS/Android binaries during prebuild.`,
      });
    }
  }

  for (const key of NATIVE_EXPO_IOS_KEYS) {
    if (stableJson(baseExpo.ios?.[key]) !== stableJson(targetExpo.ios?.[key])) {
      findings.push({
        severity: "BREAKING_NATIVE",
        category: "app.json (iOS)",
        rule: "EXPO_IOS_NATIVE_CONFIG_CHANGED",
        subject: `expo.ios.${key}`,
        before: stableJson(baseExpo.ios?.[key]),
        after: stableJson(targetExpo.ios?.[key]),
        detail: `expo.ios.${key} changed in app.json — requires a new iOS native build.`,
      });
    }
  }

  for (const key of NATIVE_EXPO_ANDROID_KEYS) {
    if (stableJson(baseExpo.android?.[key]) !== stableJson(targetExpo.android?.[key])) {
      findings.push({
        severity: "BREAKING_NATIVE",
        category: "app.json (Android)",
        rule: "EXPO_ANDROID_NATIVE_CONFIG_CHANGED",
        subject: `expo.android.${key}`,
        before: stableJson(baseExpo.android?.[key]),
        after: stableJson(targetExpo.android?.[key]),
        detail: `expo.android.${key} changed in app.json — requires a new Android native build.`,
      });
    }
  }

  // Special Expo gotcha: if runtimeVersion policy is "appVersion", changing expo.version
  // changes the native runtime compatibility boundary!
  const runtimePolicy =
    targetExpo.runtimeVersion?.policy || baseExpo.runtimeVersion?.policy || "";
  if (
    runtimePolicy === "appVersion" &&
    stableJson(baseExpo.version) !== stableJson(targetExpo.version)
  ) {
    findings.push({
      severity: "BREAKING_NATIVE",
      category: "app.json",
      rule: "APP_VERSION_BOUND_TO_RUNTIME_VERSION",
      subject: "expo.version (runtimeVersion.policy=appVersion)",
      before: baseExpo.version,
      after: targetExpo.version,
      detail: `expo.version changed (${baseExpo.version} → ${targetExpo.version}) while runtimeVersion.policy is 'appVersion', requiring a new native build.`,
    });
  }

  return findings;
}

/**
 * Diff native directories (`ios/`, `android/`, `patches/`, `eas.json`, Babel/Metro native hooks).
 */
function analyzeNativeFilesDiff(repoDir, baseRef, targetRef, changedFiles) {
  const findings = [];

  const iosFiles = changedFiles.filter((f) => f.startsWith("ios/"));
  if (iosFiles.length > 0) {
    findings.push({
      severity: "BREAKING_NATIVE",
      category: "ios/",
      rule: "NATIVE_IOS_FILES_CHANGED",
      subject: `${iosFiles.length} file(s) in ios/`,
      detail: `Native iOS project files modified (${iosFiles.slice(0, 4).join(", ")}${iosFiles.length > 4 ? ", ..." : ""}).`,
    });
  }

  const androidFiles = changedFiles.filter((f) => f.startsWith("android/"));
  if (androidFiles.length > 0) {
    findings.push({
      severity: "BREAKING_NATIVE",
      category: "android/",
      rule: "NATIVE_ANDROID_FILES_CHANGED",
      subject: `${androidFiles.length} file(s) in android/`,
      detail: `Native Android project files modified (${androidFiles.slice(0, 4).join(", ")}${androidFiles.length > 4 ? ", ..." : ""}).`,
    });
  }

  const patchFiles = changedFiles.filter((f) => f.startsWith("patches/"));
  if (patchFiles.length > 0) {
    findings.push({
      severity: "BREAKING_NATIVE",
      category: "patches/",
      rule: "PATCH_PACKAGE_CHANGED",
      subject: patchFiles.join(", "),
      detail: `patch-package patch file(s) modified (${patchFiles.join(", ")}) — may alter patched native modules.`,
    });
  }

  const pluginFiles = changedFiles.filter((f) => f.startsWith("plugins/"));
  if (pluginFiles.length > 0) {
    findings.push({
      severity: "BREAKING_NATIVE",
      category: "plugins/",
      rule: "LOCAL_EXPO_CONFIG_PLUGIN_CHANGED",
      subject: pluginFiles.join(", "),
      detail: `Custom Expo config plugin(s) modified (${pluginFiles.join(", ")}) — alters generated native Gradle/Xcode project.`,
    });
  }

  if (changedFiles.includes("eas.json")) {
    const baseEas = readJsonAtRef(repoDir, baseRef, "eas.json");
    const targetEas = readJsonAtRef(repoDir, targetRef, "eas.json");
    if (stableJson(baseEas?.build) !== stableJson(targetEas?.build)) {
      findings.push({
        severity: "WARNING",
        category: "eas.json",
        rule: "EAS_BUILD_PROFILE_CHANGED",
        subject: "eas.json#build",
        detail: "EAS Build profile settings in eas.json changed (check NDK/Xcode image, env, or developmentClient flags).",
      });
    }
  }

  for (const bundlerFile of [
    "babel.config.js",
    "babel.config.cjs",
    "metro.config.js",
    "metro.config.cjs",
  ]) {
    if (changedFiles.includes(bundlerFile)) {
      const diffPatch =
        runGit(repoDir, ["diff", `${baseRef}...${targetRef}`, "--", bundlerFile], {
          allowFail: true,
        }) || "";
      if (/reanimated|worklets|nativewind|expo-router| inlineRequires/i.test(diffPatch)) {
        findings.push({
          severity: "WARNING",
          category: "bundler",
          rule: "BUNDLER_NATIVE_PLUGIN_CHANGED",
          subject: bundlerFile,
          detail: `${bundlerFile} modified native-coupled transform plugin settings (e.g., Reanimated worklets / NativeWind / Expo Router).`,
        });
      }
    }
  }

  return findings;
}

/**
 * Optional Layer 2: Run official `@expo/fingerprint` hash comparison if installed in target repo.
 */
function runExpoFingerprintDiff(repoDir, baseRef, targetRef) {
  const fingerprintBin = join(repoDir, "node_modules", ".bin", "expo-fingerprint");
  const fingerprintPkg = join(repoDir, "node_modules", "@expo", "fingerprint");
  if (!existsSync(fingerprintBin) && !existsSync(fingerprintPkg)) {
    return {
      executed: false,
      reason: "@expo/fingerprint not installed in target repo node_modules (Layer 1 git-object deterministic rules covered all files)",
    };
  }

  let tmpWorktree = null;
  try {
    const baseOut = execFileSync(
      "npx",
      ["--no-install", "@expo/fingerprint", "fingerprint:generate"],
      {
        cwd: repoDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    const baseFp = JSON.parse(baseOut);

    tmpWorktree = mkdtempSync(join(tmpdir(), "expo-pilot-fp-"));
    runGit(repoDir, ["worktree", "add", "--detach", tmpWorktree, targetRef]);
    const mainNodeModules = join(repoDir, "node_modules");
    const wtNodeModules = join(tmpWorktree, "node_modules");
    if (existsSync(mainNodeModules) && !existsSync(wtNodeModules)) {
      symlinkSync(mainNodeModules, wtNodeModules, "dir");
    }

    const targetOut = execFileSync(
      "npx",
      ["--no-install", "@expo/fingerprint", "fingerprint:generate"],
      {
        cwd: tmpWorktree,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    const targetFp = JSON.parse(targetOut);

    return {
      executed: true,
      baseHash: baseFp.hash,
      targetHash: targetFp.hash,
      matches: baseFp.hash === targetFp.hash,
    };
  } catch (err) {
    return {
      executed: false,
      reason: `@expo/fingerprint skipped: ${err.message.split("\n")[0]}`,
    };
  } finally {
    if (tmpWorktree) {
      runGit(repoDir, ["worktree", "remove", "--force", tmpWorktree], { allowFail: true });
      rmSync(tmpWorktree, { recursive: true, force: true });
    }
  }
}

/**
 * Main deterministic native-change lint runner.
 */
export function runDeterministicNativeLint(
  repoDir,
  {
    baseRef = "HEAD",
    targetRef = "upstream/development",
    skipFingerprint = false,
  } = {}
) {
  const resolvedDir = resolve(repoDir);
  const resolvedTarget =
    runGit(resolvedDir, ["rev-parse", "--verify", targetRef], { allowFail: true })
      ? targetRef
      : runGit(resolvedDir, ["rev-parse", "--verify", "origin/development"], { allowFail: true })
        ? "origin/development"
        : targetRef;

  const targetSha = runGit(resolvedDir, ["rev-parse", "--verify", resolvedTarget], {
    allowFail: true,
  });
  if (!targetSha) {
    throw new Error(
      `Cannot resolve target ref '${targetRef}'. Run the Fetch step first or specify --target <remote>/<branch>.`
    );
  }

  const mergeBase =
    runGit(resolvedDir, ["merge-base", baseRef, resolvedTarget], { allowFail: true }) || baseRef;

  const changedFilesRaw =
    runGit(resolvedDir, ["diff", "--name-only", `${mergeBase}..${resolvedTarget}`], {
      allowFail: true,
    }) || "";
  const changedFiles = changedFilesRaw.split(/\r?\n/).filter(Boolean);

  const pkgAnalysis = analyzePackageJsonChanges(resolvedDir, mergeBase, resolvedTarget);
  const expoConfigFindings = analyzeExpoConfigChanges(
    resolvedDir,
    mergeBase,
    resolvedTarget,
    changedFiles
  );
  const nativeFileFindings = analyzeNativeFilesDiff(
    resolvedDir,
    mergeBase,
    resolvedTarget,
    changedFiles
  );

  const findings = [
    ...pkgAnalysis.findings,
    ...expoConfigFindings,
    ...nativeFileFindings,
  ];

  const fingerprint = skipFingerprint
    ? { executed: false, reason: "Skipped via --skip-fingerprint" }
    : runExpoFingerprintDiff(resolvedDir, mergeBase, resolvedTarget);

  if (fingerprint.executed && !fingerprint.matches) {
    findings.push({
      severity: "BREAKING_NATIVE",
      category: "@expo/fingerprint",
      rule: "EXPO_FINGERPRINT_HASH_MISMATCH",
      subject: `${fingerprint.baseHash.slice(0, 12)} → ${fingerprint.targetHash.slice(0, 12)}`,
      detail: `@expo/fingerprint native runtime hash changed (${fingerprint.baseHash} → ${fingerprint.targetHash}).`,
    });
  }

  const breakingCount = findings.filter(
    (f) => f.severity === "CRITICAL" || f.severity === "BREAKING_NATIVE"
  ).length;
  const warningCount = findings.filter((f) => f.severity === "WARNING").length;

  const verdict =
    breakingCount > 0
      ? "NATIVE_REBUILD_REQUIRED"
      : warningCount > 0
        ? "REVIEW_RECOMMENDED"
        : "SAFE_JS_ONLY";

  return {
    repoDir: resolvedDir,
    baseRef,
    mergeBase,
    targetRef: resolvedTarget,
    changedFilesCount: changedFiles.length,
    changedFiles,
    verdict,
    breakingCount,
    warningCount,
    findings,
    jsOnlyDependencyChanges: pkgAnalysis.jsOnlyChanges,
    fingerprint,
  };
}

export function formatNativeLintReport(report) {
  const lines = [];
  lines.push(
    `Deterministic Native Lint: ${report.baseRef} (base ${report.mergeBase.slice(0, 7)}) → ${report.targetRef}`
  );
  lines.push(`Changed files inspected: ${report.changedFilesCount}`);
  if (report.fingerprint.executed) {
    lines.push(
      `@expo/fingerprint: ${report.fingerprint.matches ? "MATCH" : "CHANGED"} (${report.fingerprint.baseHash.slice(0, 10)} → ${report.fingerprint.targetHash.slice(0, 10)})`
    );
  } else {
    lines.push(`@expo/fingerprint: ${report.fingerprint.reason}`);
  }
  lines.push("");

  if (report.findings.length === 0) {
    lines.push("✅ VERDICT: SAFE_JS_ONLY — Zero breaking native or package.json native changes detected.");
  } else {
    lines.push(
      report.verdict === "NATIVE_REBUILD_REQUIRED"
        ? `🚨 VERDICT: NATIVE_REBUILD_REQUIRED (${report.breakingCount} breaking native change(s), ${report.warningCount} warning(s))`
        : `⚠️  VERDICT: REVIEW_RECOMMENDED (${report.warningCount} warning(s), 0 confirmed breaking changes)`
    );
    lines.push("");
    for (const f of report.findings) {
      const icon =
        f.severity === "CRITICAL"
          ? "🛑"
          : f.severity === "BREAKING_NATIVE"
            ? "🚨"
            : "⚠️ ";
      lines.push(`  ${icon} [${f.severity}] (${f.category}) ${f.subject}`);
      lines.push(`     ${f.detail}`);
    }
  }

  if (report.jsOnlyDependencyChanges.length > 0) {
    lines.push("");
    lines.push("ℹ️  Pure-JS dependency changes (safe for native runtime):");
    for (const j of report.jsOnlyDependencyChanges) {
      lines.push(`  • ${j.pkg}: ${j.before} → ${j.after} (${j.reason})`);
    }
  }

  return lines.join("\n");
}

// CLI usage:
// node src/native-lint.mjs [--repo /path] [--base HEAD] [--target upstream/development] [--json] [--fail-on-native]
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const getFlag = (name, fallback) => {
    const idx = args.indexOf(name);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
  };
  const repoDir = getFlag("--repo", process.cwd());
  const baseRef = getFlag("--base", "HEAD");
  const targetRef = getFlag(
    "--target",
    `${process.env.UPSTREAM_REMOTE || "upstream"}/${process.env.UPSTREAM_BRANCH || "development"}`
  );
  const skipFingerprint = args.includes("--skip-fingerprint");
  const asJson = args.includes("--json");
  const failOnNative = args.includes("--fail-on-native");

  try {
    const report = runDeterministicNativeLint(repoDir, {
      baseRef,
      targetRef,
      skipFingerprint,
    });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatNativeLintReport(report));
    }
    if (failOnNative && report.verdict === "NATIVE_REBUILD_REQUIRED") {
      process.exit(2);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
