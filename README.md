# 🚀 Expo Gum Pilot (`expo-gum-pilot`)

Interactive **[Charm `gum`](https://github.com/charmbracelet/gum)** CLI & deterministic native-change linter for forked/team **Expo & React Native** projects.

It automates your pre-build release checklist in one interactive terminal flow (plus a `--ci` headless mode for scheduled checks):

1. **Fetch Upstream `development`** — Automatically detects your fork's upper origin (`upstream`, or auto-registers `upstream` from GitHub fork metadata via `gh`) and fetches `development`.
2. **Deterministic Native-Change Lint *(skippable)*** — Combines **Static Git-Object Native Surface Analysis** + **`@expo/fingerprint`** to tell you with 100% deterministic certainty whether incoming changes break existing native binaries / OTA updates.
3. **Non-Deterministic Change Check *(skippable)*** — Runs **Gemini AI Diff Crash Analysis** (`@google/genai` with `gemini-helium`) alongside `expo-doctor`, `tsc --noEmit`, and `npm run lint`.
4. **Target Platform Checkboxes** — Multi-select **Android**, **iOS**, **both**, or **neither** (to run checks only).
5. **Updating vs. Replacing Toggle *(default: `Updating = true`)***:
   - **Updating (`true`, default)**: Automatically bumps `expo.version`, `expo.android.versionCode` (required because Google Play rejects equal/lower version codes), and `expo.ios.buildNumber`.
   - **Replacing (`false`)**: Keeps `version`, `versionCode`, and `buildNumber` unchanged (useful when re-building after an Apple App Store review rejection or replacing an internal build).

---

## 🔍 What Deterministic Lint Checks Native Breakage in Expo?

In Expo / React Native, **ESLint cannot detect native binary breakage** because ESLint only parses JS/TS syntax. The industry-standard deterministic approach combines two layers — both built into `src/native-lint.mjs`:

1. **Static Git-Object Native Surface Diff** *(works immediately after `git fetch` before you even merge or `npm install`)*
2. **`@expo/fingerprint`** *(official Expo deterministic native runtime hasher when `node_modules` is installed)*

### Exact Changes That Crash Existing Native Binaries (Require `eas build`, Not OTA)

| Category | What Breaks the Native Layer | Why It Crashes |
| --- | --- | --- |
| **Core SDKs (`package.json`)** | Bumping `expo`, `react-native`, `expo-modules-core`, `expo-dev-client`, or `expo-updates` | Alters JSI / TurboModule / Fabric C++ ABI between JS bundle and native runtime |
| **Native Packages (`package.json`)** | Adding, removing, or changing versions of modules containing `expo-module.config.json`, `*.podspec`, `android/build.gradle`, `ios/`, `react-native.config.js`, or `codegenConfig` (e.g. `expo-camera`, `@shopify/react-native-skia`, `react-native-reanimated`) | JS calls `requireNativeModule(...)` or `TurboModuleRegistry.getEnforcing(...)` for symbols missing in the installed binary |
| **Expo Config (`app.json` / `app.config.*`)** | Edits to `plugins`, `sdkVersion`, `runtimeVersion`, `newArchEnabled`, `scheme`, `ios.entitlements`, `ios.infoPlist`, `ios.bundleIdentifier`, `android.permissions`, `android.intentFilters`, `android.package`, `icon`, `splash`, or `expo.version` when `runtimeVersion.policy === "appVersion"` | Baked into `Info.plist`, `AndroidManifest.xml`, entitlements, and native resources only at prebuild/compile time |
| **Bare Native Trees** | Any file modified under `ios/**` or `android/**` | Swift/Obj-C/Kotlin/Java/Gradle/Podfile changes only take effect after compiling a new `.ipa` / `.aab` |
| **Native Patches & Build Hooks** | Changes in `patches/**` (`patch-package`), `eas.json` build environments, or Reanimated/worklet Babel/Metro plugins | Modifies compiled native vendor code or worklet serialization |

*(Pure-JS dependency changes — such as `zod`, `axios`, `zustand`, `dayjs`, or `@react-navigation/*` JS routers when peer native modules didn't change — are automatically recognized as **`SAFE_JS_ONLY`**.)*

---

## ⚡ Quick Install & Local Sync

Clone this repository once on your local machine and run `./install.sh`:

```bash
git clone https://github.com/AadityaLamichhane/expo-gum-pilot.git
cd expo-gum-pilot
./install.sh
```

`install.sh` checks/installs Charm `gum`, installs npm dependencies, and symlinks `expo-pilot` into `~/.local/bin/expo-pilot`.

To pull future updates locally anytime:

```bash
git -C /path/to/expo-gum-pilot pull
```

---

## 🖥️ Usage

Run `expo-pilot` directly inside your Expo project directory (for example, inside your `Mobile` checkout):

```bash
cd /path/to/your-expo-app
expo-pilot
```

Or point `--repo` at your Expo project from anywhere:

```bash
expo-pilot --repo ~/projects/Mobile --branch development
```

### Optional Flags

```text
--repo <dir>         Target Expo repository path (default: current directory)
--remote <name>      Upstream remote name (default: auto-detect 'upstream' or GitHub fork parent)
--branch <name>      Target upstream branch to fetch & lint (default: development)
--dry-run            Preview version bumps and EAS Build commands without modifying files
--no-fetch           Skip network fetch and compare against local remote-tracking refs
--ci                 Run non-interactively (Fetch + Deterministic Lint + Non-Deterministic Check)
--json               Emit structured JSON report in --ci mode
```

### Enabling Gemini AI Non-Deterministic Diff Analysis

Export `GEMINI_API_KEY` in your shell profile (`~/.zshrc` or `~/.bashrc`) to enable AI runtime crash analysis during Step 3:

```bash
export GEMINI_API_KEY="your-api-key"
```

*(If `GEMINI_API_KEY` is unset, Step 3 still runs `expo-doctor`, `tsc --noEmit`, and `npm run lint` and cleanly skips the AI step.)*

---

## 🧪 Running Tests

```bash
npm test
```
