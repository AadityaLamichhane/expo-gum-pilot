# 🤖 Telegram + n8n + GitHub Actions + EAS Build Setup

Trigger your entire Expo native-change check, version bump (`Updating` vs `Replacing`), and iOS/Android EAS Build **on-demand from Telegram** — either by **tapping interactive checkboxes** or by **messaging the AI Agent in plain English**!

## Architecture

```text
Telegram Bot  ──(message or checkbox tap)──▶  n8n Cloud / Self-Hosted
   ▲                                                │
   │  1. /pilot shows live inline checkboxes        │  2. Plain text goes to Gemini
   │     [✅] Fetch upstream development             │     (gemini-helium) to pre-fill
   │     [✅] Deterministic Native Lint              │     checkboxes automatically
   │     [✅] Non-Deterministic AI/TS Check          │
   │     [🔄 Mode: Updating (Bump Version)]          ▼
   │     [✅ Android]  [✅ iOS]               GitHub Actions (workflow_dispatch)
   │     [📦 Profile: production]             • Runs expo-gum-pilot checks
   │     [🔍 Checks Only] [🚀 Launch]         • Bumps version/versionCode (if Updating)
   │                                          • Triggers `eas build --no-wait`
   └──────(Report + EAS Build links)──────────┴── POSTs callback to n8n Webhook
```

No Redis or database is required in n8n: all 6 checkbox/toggle states and the EAS profile are encoded cleanly inside Telegram's 64-byte `callback_data` (`ep:111111:p:t0`).

---

## Step 1: Add the GitHub Actions Runner to Your Expo Repo

Inside your local Expo checkout (e.g. `Mobile`), run:

```bash
expo-pilot --init-github-action --repo /path/to/Mobile
```

*(Or copy [`../github-actions/expo-release-pilot.yml`](../github-actions/expo-release-pilot.yml) to `.github/workflows/expo-release-pilot.yml` in your Expo repo and push to GitHub.)*

In your Expo repository on GitHub, open **Settings → Secrets and variables → Actions** and add:

| Secret Name | Purpose |
| --- | --- |
| `EXPO_TOKEN` | Expo access token from `https://expo.dev/settings/access-tokens` so GitHub Actions can launch `eas build` |
| `GEMINI_API_KEY` | Enables Gemini AI non-deterministic crash diff review during Step 3 |
| `N8N_CALLBACK_WEBHOOK_URL` | The **Production URL** of the `GitHub Actions Callback Webhook` node in your n8n workflow (e.g. `https://<your-n8n>/webhook/expo-pilot-callback`) |
| `UPSTREAM_REPO_URL` *(optional)* | Upstream Git URL if fetching from an external/private upstream repo (e.g. `https://github.com/hither2forlorn/Khumbaya-1.git`) |
| `UPSTREAM_GH_PAT` *(optional)* | GitHub Personal Access Token if the upstream parent repository is private |

---

## Step 2: Create a Telegram Bot (30 seconds)

1. Message **[@BotFather](https://t.me/BotFather)** on Telegram and send `/newbot`.
2. Copy the **Bot HTTP API Token** (e.g. `123456789:ABCdef...`).

---

## Step 3: Import the Workflow into n8n

1. Open your **n8n** dashboard (n8n Cloud or self-hosted) → **Create Workflow** → **⋮ (Menu) → Import from File...**
2. Select [`telegram-expo-pilot.workflow.json`](./telegram-expo-pilot.workflow.json).
3. Connect your Telegram credential on the **`Telegram Trigger`** node using your BotFather token.
4. Open the **`Workflow Config`** (and **`Callback Config`**) node and fill in (or set via n8n environment variables):
   - `telegramBotToken`: your BotFather token
   - `githubOwner`: `AadityaLamichhane`
   - `githubRepo`: `Mobile` *(or your target Expo repo name)*
   - `githubRef`: `main` *(branch where `.github/workflows/expo-release-pilot.yml` lives)*
   - `upstreamBranch`: `development`
   - `githubToken`: GitHub Fine-Grained PAT with **Actions: Read & Write** permission on your Expo repo
   - `geminiApiKey`: your Gemini API key (for natural-language chat parsing in Telegram)
   - `allowedTelegramUserId` *(recommended)*: your numeric Telegram user ID so only you can launch builds
5. Copy the Production URL from the **`GitHub Actions Callback Webhook`** node and save it as `N8N_CALLBACK_WEBHOOK_URL` in your GitHub repo's Actions secrets.
6. Toggle the n8n workflow to **Active**!

---

## Step 4: How to Use It in Telegram

- **Interactive Checkboxes UI**: Send `/pilot` (or `/build`) to your Telegram bot. Tap any checkbox to skip/enable **Fetch**, **Deterministic Native Lint**, **Non-Deterministic Check**, toggle **Updating (Bump Version)** ↔ **Replacing (Keep Version)**, pick **Android** / **iOS**, cycle **EAS Profile**, and tap **🚀 Launch Pipeline** (or **🔍 Run Checks Only**).
- **Natural-Language AI Agent**: Just message your bot naturally:
  - *"Check if upstream development has any breaking native or package.json changes without building"*
  - *"Fetch dev, skip non-deterministic check, keep existing version because Apple rejected it, and build iOS only"*
  - *"Fetch dev, run all checks, bump version and build Android + iOS for production"*
  Gemini (`gemini-helium`) pre-configures all checkboxes from your message and sends you the interactive card ready for 1-tap confirmation!
