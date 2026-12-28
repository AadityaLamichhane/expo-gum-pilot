# 🚀 Expo Gum Pilot (`expo-gum-pilot`)

On-demand **Telegram + n8n AI/Checkbox Cloud Automation** AND interactive local **[Charm `gum`](https://github.com/charmbracelet/gum) CLI** for forked/team **Expo & React Native** projects.

Run the exact same deterministic native-change linter, AI diff check, `Updating` vs. `Replacing` version manager, and iOS/Android **EAS Build** dispatcher **either from Telegram (via n8n + GitHub Actions) OR locally in your terminal (via `gum`)** — with **no recurring cron timers required**.

---

## ✨ What It Automates

1. **Fetch Upstream `development`** *(skippable)* — Fetches `development` from your fork's upper origin (`upstream`, or auto-registers `upstream` from GitHub fork metadata via `gh`).
2. **Deterministic Native-Change Lint** *(skippable)* — Combines **Static Git-Object Native Surface Analysis** + **`@expo/fingerprint`** to deterministically verify whether incoming changes will crash existing native binaries / OTA updates.
3. **Non-Deterministic Change Check** *(skippable)* — Runs **Gemini AI Diff Crash Analysis** (`@google/genai` with `gemini-helium`) alongside `expo-doctor`, `tsc --noEmit`, and `npm run lint`.
4. **Target Platform Multi-Select** — Choose **Android**, **iOS**, **both**, or **none** (checks only).
5. **Updating vs. Replacing Toggle** *(default: `Updating = true`)*:
   - **Updating (`true`, default)**: Automatically bumps `expo.version`, `expo.android.versionCode` *(Google Play rejects equal or lower `versionCode` on upgrades)*, and `expo.ios.buildNumber`.
   - **Replacing (`false`)**: Keeps `version`, `versionCode`, and `buildNumber` unchanged *(useful when re-building after an Apple App Store review rejection or replacing an internal binary)*.

---

## 🤖 Mode 1: Telegram + n8n Cloud Integration (Chat AI Agent + Inline Checkboxes)

Trigger everything from **Telegram** without opening your laptop:
- Send `/pilot` in Telegram to get **live inline checkboxes & toggle buttons** right inside chat (`[✅] Fetch`, `[✅] Deterministic Native Lint`, `[✅] Non-Deterministic Check`, `[🔄 Mode: Updating]` ↔ `[♻️ Mode: Replacing]`, `[✅ Android]`, `[✅ iOS]`, `[🚀 Launch Pipeline]`).
- Or **tell the AI Agent in plain English** in Telegram (e.g., *"fetch dev, check native changes, keep version since Apple rejected it, and build iOS only"*) — Gemini (`gemini-helium`) pre-fills the checkboxes and dispatches **GitHub Actions (`workflow_dispatch`) + EAS Build**, then sends the full report + clickable EAS Build links back to Telegram!

### Quick Cloud Setup (3 Steps)

1. **Install the GitHub Action into your Expo repo** (e.g. `Mobile`):
   ```bash
   expo-pilot --init-github-action --repo /path/to/Mobile
   ```
   Commit & push `.github/workflows/expo-release-pilot.yml`, then add `EXPO_TOKEN`, `GEMINI_API_KEY`, and `N8N_CALLBACK_WEBHOOK_URL` to your repo's GitHub Actions Secrets.
2. **Import [`n8n/telegram-expo-pilot.workflow.json`](./n8n/telegram-expo-pilot.workflow.json)** into n8n (`Import from File...`).
3. Fill in your BotFather token, GitHub repo (`AadityaLamichhane/Mobile`), GitHub PAT, and Gemini API key in the **`Workflow Config`** node and activate!

👉 **Full step-by-step guide:** [`n8n/README.md`](./n8n/README.md)

---

## 🖥️ Mode 2: Local Interactive Charm `gum` CLI

Clone & link `expo-pilot` locally so you can run or maintain it directly from your terminal anytime:

```bash
git clone https://github.com/AadityaLamichhane/expo-gum-pilot.git
cd expo-gum-pilot
./install.sh
```

Then run inside any Expo checkout:

```bash
cd /path/to/Mobile
expo-pilot
```

To pull updates locally anytime:

```bash
git -C /path/to/expo-gum-pilot pull
```

---

## 🔍 What Deterministic Lint Checks Native Breakage in Expo?

ESLint only checks JS/TS syntax and **cannot** detect native runtime breakage. `src/native-lint.mjs` combines **Static Git-Object Native Surface Analysis** *(works immediately after `git fetch`, before merging or `npm install`)* with **`@expo/fingerprint`**:

| Category | What Breaks the Native Layer | Why It Crashes |
| --- | --- | --- |
| **Core SDKs (`package.json`)** | Bumping `expo`, `react-native`, `expo-modules-core`, `expo-dev-client`, or `expo-updates` | Alters JSI / TurboModule / Fabric C++ ABI between JS bundle and native runtime |
| **Native Packages (`package.json`)** | Adding, removing, or changing versions of modules containing `expo-module.config.json`, `*.podspec`, `android/build.gradle`, `ios/`, `react-native.config.js`, or `codegenConfig` (e.g. `expo-camera`, `@shopify/react-native-skia`, `react-native-reanimated`) | JS calls `requireNativeModule(...)` / `TurboModuleRegistry.getEnforcing(...)` for symbols missing in the installed binary |
| **Expo Config (`app.json` / `app.config.*`)** | Edits to `plugins`, `sdkVersion`, `runtimeVersion`, `newArchEnabled`, `scheme`, `ios.entitlements`, `ios.infoPlist`, `ios.bundleIdentifier`, `android.permissions`, `android.intentFilters`, `android.package`, `icon`, `splash`, or `expo.version` when `runtimeVersion.policy === "appVersion"` | Baked into `Info.plist`, `AndroidManifest.xml`, entitlements, and native resources only at prebuild/compile time |
| **Bare Native Trees** | Any file modified under `ios/**` or `android/**` | Swift/Obj-C/Kotlin/Java/Gradle/Podfile changes require compiling a new `.ipa` / `.aab` |
| **Native Patches & Build Hooks** | Changes in `patches/**` (`patch-package`), `eas.json` build profiles, or Reanimated/worklet Babel/Metro plugins | Modifies compiled native vendor code or worklet serialization |

*(Pure-JS dependency changes like `zod`, `axios`, `zustand`, `dayjs`, or `@react-navigation/*` JS routers are automatically recognized as **`SAFE_JS_ONLY`**.)*

---

## 🧪 Running Tests

```bash
npm test
```
