/**
 * Compact 16-byte Telegram Inline Keyboard Callback State Machine
 *
 * Encodes all 6 interactive checkboxes/toggles + EAS profile + action inside
 * Telegram's strict 64-byte `callback_data` limit — requiring ZERO external
 * Redis/database state in n8n!
 *
 * Format: `ep:<6-bit-flags>:<profile-code>:<action>`
 *   bits: [fetch, deterministic, nondeterministic, updating, ios, android]
 *   profile: `p` (production) | `v` (preview) | `d` (development)
 *   action:
 *     - `t0`..`t5` : toggle bit 0..5 in-place
 *     - `prof`     : cycle EAS profile (production -> preview -> development)
 *     - `chk`      : run selected verification checks ONLY (platforms = none)
 *     - `run`      : dispatch GitHub Actions with selected checks, version mode, and platforms
 */

const PROFILE_TO_CODE = {
  production: "p",
  preview: "v",
  development: "d",
};

const CODE_TO_PROFILE = {
  p: "production",
  v: "preview",
  d: "development",
};

const PROFILE_ORDER = ["production", "preview", "development"];

export function defaultPilotState() {
  return {
    fetch: true,
    deterministic: true,
    nondeterministic: true,
    updating: true, // Default true: bump version & Android versionCode
    ios: true,
    android: true,
    profile: "production",
  };
}

export function encodeCallbackData(state, action = "noop") {
  const bits = [
    state.fetch ? "1" : "0",
    state.deterministic ? "1" : "0",
    state.nondeterministic ? "1" : "0",
    state.updating ? "1" : "0",
    state.ios ? "1" : "0",
    state.android ? "1" : "0",
  ].join("");
  const pCode = PROFILE_TO_CODE[state.profile] || "p";
  return `ep:${bits}:${pCode}:${action}`;
}

export function decodeAndApplyCallback(callbackData) {
  const parts = String(callbackData || "").split(":");
  if (parts.length !== 4 || parts[0] !== "ep" || parts[1].length !== 6) {
    return { state: defaultPilotState(), action: "init" };
  }
  const bits = parts[1].split("").map((c) => c === "1");
  const state = {
    fetch: bits[0],
    deterministic: bits[1],
    nondeterministic: bits[2],
    updating: bits[3],
    ios: bits[4],
    android: bits[5],
    profile: CODE_TO_PROFILE[parts[2]] || "production",
  };
  const action = parts[3];

  const keys = ["fetch", "deterministic", "nondeterministic", "updating", "ios", "android"];
  if (/^t[0-5]$/.test(action)) {
    const idx = Number.parseInt(action[1], 10);
    state[keys[idx]] = !state[keys[idx]];
    return { state, action: "edit" };
  }

  if (action === "prof") {
    const nextIdx = (PROFILE_ORDER.indexOf(state.profile) + 1) % PROFILE_ORDER.length;
    state.profile = PROFILE_ORDER[nextIdx];
    return { state, action: "edit" };
  }

  if (action === "chk") {
    return {
      state: { ...state, ios: false, android: false },
      action: "dispatch",
    };
  }

  if (action === "run") {
    return { state, action: "dispatch" };
  }

  return { state, action: "edit" };
}

export function buildTelegramMenuPayload(state, summaryHeader = "") {
  const box = (b) => (b ? "✅" : "⬜");
  const platforms =
    state.android && state.ios
      ? "Android + iOS (all)"
      : state.android
        ? "Android only"
        : state.ios
          ? "iOS only"
          : "None (Checks only)";

  const lines = [
    "🚀 *Expo Release Pilot*",
    summaryHeader ? `_${summaryHeader}_\n` : "",
    "*Verification Checkboxes:*",
    `${box(state.fetch)} 1. Fetch upstream \`development\``,
    `${box(state.deterministic)} 2. Deterministic Native-Change Lint`,
    `${box(state.nondeterministic)} 3. Non-Deterministic AI/TS/ESLint Check`,
    "",
    "*Build & Version Configuration:*",
    `• *Version Mode:* ${
      state.updating
        ? "🔄 *UPDATING* _(bumps version + Android versionCode)_"
        : "♻️ *REPLACING* _(keeps existing version)_"
    }`,
    `• *Target Platforms:* *${platforms}*`,
    `• *EAS Profile:* \`${state.profile}\``,
    "",
    "Tap any option below to toggle, or press *Launch Pipeline*:",
  ].filter(Boolean);

  const inline_keyboard = [
    [
      {
        text: `${box(state.fetch)} 1. Fetch Upstream dev`,
        callback_data: encodeCallbackData(state, "t0"),
      },
    ],
    [
      {
        text: `${box(state.deterministic)} 2. Deterministic Native Lint`,
        callback_data: encodeCallbackData(state, "t1"),
      },
    ],
    [
      {
        text: `${box(state.nondeterministic)} 3. Non-Deterministic Check`,
        callback_data: encodeCallbackData(state, "t2"),
      },
    ],
    [
      {
        text: state.updating
          ? "🔄 Mode: Updating (Bump Version)"
          : "♻️ Mode: Replacing (Keep Version)",
        callback_data: encodeCallbackData(state, "t3"),
      },
    ],
    [
      {
        text: `${box(state.android)} Android`,
        callback_data: encodeCallbackData(state, "t5"),
      },
      {
        text: `${box(state.ios)} iOS`,
        callback_data: encodeCallbackData(state, "t4"),
      },
    ],
    [
      {
        text: `📦 Profile: ${state.profile} (tap to switch)`,
        callback_data: encodeCallbackData(state, "prof"),
      },
    ],
    [
      {
        text: "🔍 Run Checks Only",
        callback_data: encodeCallbackData(state, "chk"),
      },
      {
        text: "🚀 Launch Pipeline",
        callback_data: encodeCallbackData(state, "run"),
      },
    ],
  ];

  return {
    text: lines.join("\n"),
    reply_markup: { inline_keyboard },
  };
}
