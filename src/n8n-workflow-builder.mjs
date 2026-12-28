#!/usr/bin/env node
/**
 * Generates the ready-to-import n8n Workflow JSON (`n8n/telegram-expo-pilot.workflow.json`)
 * connecting Telegram (AI Agent natural-language chat + inline interactive checkboxes)
 * -> GitHub Actions (`workflow_dispatch`) + EAS Build -> Telegram Callback Report.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, "..");

export const PARSE_TELEGRAM_EVENT_CODE = `
const update = $('Telegram Trigger').first().json;
const cfg = $('Workflow Config').first().json;

const PROFILE_TO_CODE = { production: 'p', preview: 'v', development: 'd' };
const CODE_TO_PROFILE = { p: 'production', v: 'preview', d: 'development' };
const PROFILE_ORDER = ['production', 'preview', 'development'];

function defaultState() {
  return {
    fetch: true,
    deterministic: true,
    nondeterministic: true,
    updating: true,
    ios: true,
    android: true,
    profile: 'production',
  };
}

function encodeCb(s, action) {
  const bits = [s.fetch, s.deterministic, s.nondeterministic, s.updating, s.ios, s.android]
    .map((v) => (v ? '1' : '0'))
    .join('');
  return \`ep:\${bits}:\${PROFILE_TO_CODE[s.profile] || 'p'}:\${action}\`;
}

function renderMenu(s, note = '') {
  const box = (b) => (b ? '✅' : '⬜');
  const platforms =
    s.android && s.ios
      ? 'Android + iOS (all)'
      : s.android
        ? 'Android only'
        : s.ios
          ? 'iOS only'
          : 'None (Checks only)';

  const text = [
    \`🚀 *Expo Release Pilot* (\\\`\${cfg.githubOwner}/\${cfg.githubRepo}\\\`)\`,
    note ? \`_\${note}_\\n\` : '',
    '*Verification Checkboxes:*',
    \`\${box(s.fetch)} 1. Fetch upstream \\\`\${cfg.upstreamBranch || 'development'}\\\`\`,
    \`\${box(s.deterministic)} 2. Deterministic Native-Change Lint\`,
    \`\${box(s.nondeterministic)} 3. Non-Deterministic AI/TS/ESLint Check\`,
    '',
    '*Build & Version Strategy:*',
    \`• *Version Mode:* \${
      s.updating
        ? '🔄 *UPDATING* _(bumps version + Android versionCode)_'
        : '♻️ *REPLACING* _(keeps current version)_'
    }\`,
    \`• *Platforms:* *\${platforms}*\`,
    \`• *EAS Profile:* \\\`\${s.profile}\\\`\`,
    '',
    'Tap checkboxes below to toggle, or press *Launch Pipeline*:',
  ]
    .filter(Boolean)
    .join('\\n');

  const inline_keyboard = [
    [{ text: \`\${box(s.fetch)} 1. Fetch Upstream \${cfg.upstreamBranch || 'development'}\`, callback_data: encodeCb(s, 't0') }],
    [{ text: \`\${box(s.deterministic)} 2. Deterministic Native Lint\`, callback_data: encodeCb(s, 't1') }],
    [{ text: \`\${box(s.nondeterministic)} 3. Non-Deterministic Check\`, callback_data: encodeCb(s, 't2') }],
    [{
      text: s.updating ? '🔄 Mode: Updating (Bump Version)' : '♻️ Mode: Replacing (Keep Version)',
      callback_data: encodeCb(s, 't3'),
    }],
    [
      { text: \`\${box(s.android)} Android\`, callback_data: encodeCb(s, 't5') },
      { text: \`\${box(s.ios)} iOS\`, callback_data: encodeCb(s, 't4') },
    ],
    [{ text: \`📦 EAS Profile: \${s.profile} (tap to cycle)\`, callback_data: encodeCb(s, 'prof') }],
    [
      { text: '🔍 Run Checks Only', callback_data: encodeCb(s, 'chk') },
      { text: '🚀 Launch Pipeline', callback_data: encodeCb(s, 'run') },
    ],
  ];

  return { text, reply_markup: { inline_keyboard } };
}

const cb = update.callback_query;
const msg = update.message || cb?.message;
const chatId = String(msg?.chat?.id || '');
const messageId = String(msg?.message_id || '');
const fromId = String((cb?.from || update.message?.from)?.id || '');

if (cfg.allowedTelegramUserId && String(cfg.allowedTelegramUserId).trim() !== '' && fromId !== String(cfg.allowedTelegramUserId).trim()) {
  return [{
    json: {
      route: 'unauthorized',
      chatId,
      telegramBotToken: cfg.telegramBotToken,
      text: '⛔ Unauthorized Telegram user ID.',
    },
  }];
}

if (cb && cb.data) {
  const parts = String(cb.data).split(':');
  let state = defaultState();
  let action = 'init';
  if (parts.length === 4 && parts[0] === 'ep' && parts[1].length === 6) {
    const bits = parts[1].split('').map((c) => c === '1');
    state = {
      fetch: bits[0],
      deterministic: bits[1],
      nondeterministic: bits[2],
      updating: bits[3],
      ios: bits[4],
      android: bits[5],
      profile: CODE_TO_PROFILE[parts[2]] || 'production',
    };
    action = parts[3];
  }

  const keys = ['fetch', 'deterministic', 'nondeterministic', 'updating', 'ios', 'android'];
  if (/^t[0-5]$/.test(action)) {
    const idx = Number.parseInt(action[1], 10);
    state[keys[idx]] = !state[keys[idx]];
    const menu = renderMenu(state);
    return [{
      json: {
        route: 'edit_menu',
        chatId,
        messageId,
        callbackQueryId: cb.id,
        telegramBotToken: cfg.telegramBotToken,
        ...menu,
      },
    }];
  }

  if (action === 'prof') {
    state.profile = PROFILE_ORDER[(PROFILE_ORDER.indexOf(state.profile) + 1) % PROFILE_ORDER.length];
    const menu = renderMenu(state);
    return [{
      json: {
        route: 'edit_menu',
        chatId,
        messageId,
        callbackQueryId: cb.id,
        telegramBotToken: cfg.telegramBotToken,
        ...menu,
      },
    }];
  }

  if (action === 'chk' || action === 'run') {
    if (action === 'chk') {
      state.ios = false;
      state.android = false;
    }
    const platforms =
      state.android && state.ios
        ? 'all'
        : state.android
          ? 'android'
          : state.ios
            ? 'ios'
            : 'none';
    return [{
      json: {
        route: 'dispatch_github',
        chatId,
        messageId,
        callbackQueryId: cb.id,
        cfg,
        dispatchInputs: {
          run_fetch: String(state.fetch),
          run_deterministic_lint: String(state.deterministic),
          run_nondeterministic_check: String(state.nondeterministic),
          is_updating: String(state.updating),
          platforms,
          eas_profile: state.profile,
          upstream_branch: cfg.upstreamBranch || 'development',
          telegram_chat_id: chatId,
          telegram_message_id: messageId,
        },
      },
    }];
  }
}

const rawText = String(update.message?.text || '').trim();
if (!rawText || /^\\/(start|pilot|build|menu)\\b/i.test(rawText)) {
  const menu = renderMenu(defaultState(), 'Configure your Expo verification & build options:');
  return [{
    json: {
      route: 'send_menu',
      chatId,
      telegramBotToken: cfg.telegramBotToken,
      ...menu,
    },
  }];
}

return [{
  json: {
    route: 'ai_parse',
    chatId,
    messageId,
    userMessage: rawText,
    cfg,
  },
}];
`.trim();

export const PARSE_AI_INTENT_CODE = `
const prev = $('Parse Telegram Event').first().json;
const cfg = prev.cfg;
const resp = $input.first().json;

const PROFILE_TO_CODE = { production: 'p', preview: 'v', development: 'd' };
function encodeCb(s, action) {
  const bits = [s.fetch, s.deterministic, s.nondeterministic, s.updating, s.ios, s.android]
    .map((v) => (v ? '1' : '0'))
    .join('');
  return \`ep:\${bits}:\${PROFILE_TO_CODE[s.profile] || 'p'}:\${action}\`;
}

// Extract text from Gemini Interactions API response
let modelText = resp.output_text || '';
if (!modelText && Array.isArray(resp.steps)) {
  for (const step of resp.steps) {
    if (step.type === 'model_output' && Array.isArray(step.content)) {
      for (const part of step.content) {
        if (part.type === 'text' && part.text) modelText += part.text;
      }
    }
  }
}

let parsed = {};
try {
  const jsonMatch = modelText.match(/\\{[\\s\\S]*\\}/);
  if (jsonMatch) parsed = JSON.parse(jsonMatch[0]);
} catch {
  parsed = {};
}

const state = {
  fetch: typeof parsed.fetch === 'boolean' ? parsed.fetch : true,
  deterministic: typeof parsed.deterministic === 'boolean' ? parsed.deterministic : true,
  nondeterministic: typeof parsed.nondeterministic === 'boolean' ? parsed.nondeterministic : true,
  updating: typeof parsed.updating === 'boolean' ? parsed.updating : true,
  ios: typeof parsed.ios === 'boolean' ? parsed.ios : false,
  android: typeof parsed.android === 'boolean' ? parsed.android : false,
  profile: ['production', 'preview', 'development'].includes(parsed.profile)
    ? parsed.profile
    : 'production',
};

const note = parsed.summary || 'AI pre-configured your options from your message. Review & tap Launch:';
const box = (b) => (b ? '✅' : '⬜');
const platformsLabel =
  state.android && state.ios
    ? 'Android + iOS (all)'
    : state.android
      ? 'Android only'
      : state.ios
        ? 'iOS only'
        : 'None (Checks only)';

const text = [
  \`🤖 *Expo Pilot AI Assistant* (\\\`\${cfg.githubOwner}/\${cfg.githubRepo}\\\`)\`,
  \`_\${note}_\`,
  '',
  '*Selected Checkboxes:*',
  \`\${box(state.fetch)} 1. Fetch upstream \\\`\${cfg.upstreamBranch || 'development'}\\\`\`,
  \`\${box(state.deterministic)} 2. Deterministic Native-Change Lint\`,
  \`\${box(state.nondeterministic)} 3. Non-Deterministic AI/TS/ESLint Check\`,
  '',
  '*Build & Version Strategy:*',
  \`• *Version Mode:* \${state.updating ? '🔄 *UPDATING* (Bump Version)' : '♻️ *REPLACING* (Keep Version)'}\`,
  \`• *Platforms:* *\${platformsLabel}*\`,
  \`• *EAS Profile:* \\\`\${state.profile}\\\`\`,
].join('\\n');

const inline_keyboard = [
  [{ text: \`\${box(state.fetch)} 1. Fetch Upstream \${cfg.upstreamBranch || 'development'}\`, callback_data: encodeCb(state, 't0') }],
  [{ text: \`\${box(state.deterministic)} 2. Deterministic Native Lint\`, callback_data: encodeCb(state, 't1') }],
  [{ text: \`\${box(state.nondeterministic)} 3. Non-Deterministic Check\`, callback_data: encodeCb(state, 't2') }],
  [{
    text: state.updating ? '🔄 Mode: Updating (Bump Version)' : '♻️ Mode: Replacing (Keep Version)',
    callback_data: encodeCb(state, 't3'),
  }],
  [
    { text: \`\${box(state.android)} Android\`, callback_data: encodeCb(state, 't5') },
    { text: \`\${box(state.ios)} iOS\`, callback_data: encodeCb(state, 't4') },
  ],
  [{ text: \`📦 EAS Profile: \${state.profile} (tap to cycle)\`, callback_data: encodeCb(state, 'prof') }],
  [
    { text: '🔍 Run Checks Only', callback_data: encodeCb(state, 'chk') },
    { text: '🚀 Confirm & Launch', callback_data: encodeCb(state, 'run') },
  ],
];

return [{
  json: {
    chatId: prev.chatId,
    telegramBotToken: cfg.telegramBotToken,
    text,
    reply_markup: { inline_keyboard },
  },
}];
`.trim();

export const FORMAT_CALLBACK_REPORT_CODE = `
const body = $input.first().json.body || $input.first().json;
const cfg = $('Callback Config').first().json;

const statusIcon = body.status === 'success' ? '✅' : '❌';
const lines = [
  \`\${statusIcon} *Expo Release Pilot Finished* (\\\`\${body.repository || ''}\\\`)\`,
  \`Branch: \\\`\${body.branch || 'main'}\\\` · Status: *\${String(body.status || '').toUpperCase()}*\`,
  '',
];

if (body.fetch && !body.fetch.skipped) {
  lines.push(
    \`📥 *Upstream Fetch:* \\\`\${body.fetch.targetRef}\\\` (\${body.fetch.behind || 0} incoming commit(s))\`
  );
} else {
  lines.push('📥 *Upstream Fetch:* _Skipped_');
}

if (body.nativeLint && !body.nativeLint.skipped) {
  const v = body.nativeLint.verdict;
  const vIcon = v === 'NATIVE_REBUILD_REQUIRED' ? '🚨' : v === 'REVIEW_RECOMMENDED' ? '⚠️' : '✅';
  lines.push(\`\${vIcon} *Deterministic Native Lint:* *\${v}*\`);
  for (const f of (body.nativeLint.findings || []).slice(0, 5)) {
    lines.push(\`  • [\${f.category}] \\\`\${f.subject}\\\`\`);
  }
} else {
  lines.push('🔬 *Deterministic Native Lint:* _Skipped_');
}

if (body.nonDeterministic && !body.nonDeterministic.skipped) {
  const ai = body.nonDeterministic.aiReview;
  lines.push(
    \`🧠 *Non-Deterministic Check:* *\${body.nonDeterministic.overallStatus}*\` +
      (ai?.executed ? \` (Gemini Risk: *\${ai.riskLevel}*)\` : '')
  );
} else {
  lines.push('🧠 *Non-Deterministic Check:* _Skipped_');
}

if (body.version && body.version.mode && body.version.mode !== 'checks-only') {
  if (body.version.mode === 'updating') {
    lines.push(
      \`🏷️ *Version (UPDATING):* \\\`v\${body.version.before?.version} -> v\${body.version.after?.version}\\\` \` +
        \`(Android code \` +
        \`\${body.version.before?.androidVersionCode}->\${body.version.after?.androidVersionCode}, \` +
        \`iOS build \${body.version.before?.iosBuildNumber}->\${body.version.after?.iosBuildNumber})\`
    );
  } else {
    lines.push(
      \`🏷️ *Version (REPLACING):* Kept \\\`v\${body.version.after?.version}\\\` (Android code \${body.version.after?.androidVersionCode}, iOS build \${body.version.after?.iosBuildNumber})\`
    );
  }
}

const buttons = [];
if (body.runUrl) {
  buttons.push([{ text: '🔗 View GitHub Actions Run', url: body.runUrl }]);
}
if (Array.isArray(body.easBuilds)) {
  for (const b of body.easBuilds) {
    const url = b.buildDetailsPageUrl || b.url;
    if (url) {
      buttons.push([{ text: \`📦 Open EAS Build (\${b.platform || 'app'})\`, url }]);
    }
  }
}

return [{
  json: {
    chatId: body.telegramChatId || cfg.defaultTelegramChatId,
    telegramBotToken: cfg.telegramBotToken,
    text: lines.join('\\n'),
    reply_markup: buttons.length > 0 ? { inline_keyboard: buttons } : undefined,
  },
}];
`.trim();

export function buildN8nWorkflowJson() {
  return {
    name: "Expo Release Pilot — Telegram AI & Checkbox Bot -> GitHub Actions + EAS",
    nodes: [
      {
        parameters: {
          updates: ["message", "callback_query"],
          additionalFields: {},
        },
        id: "11111111-1111-4111-8111-111111111101",
        name: "Telegram Trigger",
        type: "n8n-nodes-base.telegramTrigger",
        typeVersion: 1.1,
        position: [200, 340],
        webhookId: "expo-pilot-telegram-trigger",
      },
      {
        parameters: {
          assignments: {
            assignments: [
              {
                id: "cfg-1",
                name: "telegramBotToken",
                value: "={{ $env.TELEGRAM_BOT_TOKEN || 'REPLACE_WITH_TELEGRAM_BOT_TOKEN' }}",
                type: "string",
              },
              {
                id: "cfg-2",
                name: "githubOwner",
                value: "={{ $env.GITHUB_OWNER || 'AadityaLamichhane' }}",
                type: "string",
              },
              {
                id: "cfg-3",
                name: "githubRepo",
                value: "={{ $env.GITHUB_REPO || 'Mobile' }}",
                type: "string",
              },
              {
                id: "cfg-4",
                name: "githubRef",
                value: "={{ $env.GITHUB_REF || 'main' }}",
                type: "string",
              },
              {
                id: "cfg-5",
                name: "upstreamBranch",
                value: "={{ $env.UPSTREAM_BRANCH || 'development' }}",
                type: "string",
              },
              {
                id: "cfg-6",
                name: "githubToken",
                value: "={{ $env.GITHUB_PAT || 'REPLACE_WITH_GITHUB_PAT' }}",
                type: "string",
              },
              {
                id: "cfg-7",
                name: "geminiApiKey",
                value: "={{ $env.GEMINI_API_KEY || 'REPLACE_WITH_GEMINI_API_KEY' }}",
                type: "string",
              },
              {
                id: "cfg-8",
                name: "allowedTelegramUserId",
                value: "={{ $env.ALLOWED_TELEGRAM_USER_ID || '' }}",
                type: "string",
              },
            ],
          },
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111102",
        name: "Workflow Config",
        type: "n8n-nodes-base.set",
        typeVersion: 3.4,
        position: [430, 340],
      },
      {
        parameters: {
          jsCode: PARSE_TELEGRAM_EVENT_CODE,
        },
        id: "11111111-1111-4111-8111-111111111103",
        name: "Parse Telegram Event",
        type: "n8n-nodes-base.code",
        typeVersion: 2,
        position: [660, 340],
      },
      {
        parameters: {
          rules: {
            values: [
              {
                conditions: {
                  options: { caseSensitive: true, leftValue: "", typeValidation: "strict" },
                  conditions: [
                    {
                      leftValue: "={{ $json.route }}",
                      rightValue: "send_menu",
                      operator: { type: "string", operation: "equals" },
                    },
                  ],
                  combinator: "and",
                },
                renameOutput: true,
                outputKey: "Send Menu",
              },
              {
                conditions: {
                  options: { caseSensitive: true, leftValue: "", typeValidation: "strict" },
                  conditions: [
                    {
                      leftValue: "={{ $json.route }}",
                      rightValue: "edit_menu",
                      operator: { type: "string", operation: "equals" },
                    },
                  ],
                  combinator: "and",
                },
                renameOutput: true,
                outputKey: "Edit Checkbox",
              },
              {
                conditions: {
                  options: { caseSensitive: true, leftValue: "", typeValidation: "strict" },
                  conditions: [
                    {
                      leftValue: "={{ $json.route }}",
                      rightValue: "ai_parse",
                      operator: { type: "string", operation: "equals" },
                    },
                  ],
                  combinator: "and",
                },
                renameOutput: true,
                outputKey: "AI Natural Language",
              },
              {
                conditions: {
                  options: { caseSensitive: true, leftValue: "", typeValidation: "strict" },
                  conditions: [
                    {
                      leftValue: "={{ $json.route }}",
                      rightValue: "dispatch_github",
                      operator: { type: "string", operation: "equals" },
                    },
                  ],
                  combinator: "and",
                },
                renameOutput: true,
                outputKey: "Dispatch Build",
              },
            ],
          },
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111104",
        name: "Route Action",
        type: "n8n-nodes-base.switch",
        typeVersion: 3.2,
        position: [900, 340],
      },
      {
        parameters: {
          method: "POST",
          url: "=https://api.telegram.org/bot{{ $json.telegramBotToken }}/sendMessage",
          sendBody: true,
          specifyBody: "json",
          jsonBody:
            "={{ JSON.stringify({ chat_id: $json.chatId, text: $json.text, parse_mode: 'Markdown', reply_markup: $json.reply_markup }) }}",
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111105",
        name: "Send Interactive Checkboxes",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [1200, 120],
      },
      {
        parameters: {
          method: "POST",
          url: "=https://api.telegram.org/bot{{ $json.telegramBotToken }}/editMessageText",
          sendBody: true,
          specifyBody: "json",
          jsonBody:
            "={{ JSON.stringify({ chat_id: $json.chatId, message_id: Number($json.messageId), text: $json.text, parse_mode: 'Markdown', reply_markup: $json.reply_markup }) }}",
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111106",
        name: "Update Checkboxes In-Place",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [1200, 270],
      },
      {
        parameters: {
          method: "POST",
          url: "https://generativelanguage.googleapis.com/v1/interactions",
          sendHeaders: true,
          headerParameters: {
            parameters: [
              {
                name: "x-goog-api-key",
                value: "={{ $json.cfg.geminiApiKey }}",
              },
            ],
          },
          sendBody: true,
          specifyBody: "json",
          jsonBody:
            "={{ JSON.stringify({ model: 'gemini-helium', system_instruction: 'Convert the user request for an Expo mobile build pipeline into ONLY a raw JSON object with keys: fetch (boolean, default true), deterministic (boolean, default true), nondeterministic (boolean, default true), updating (boolean, default true unless user says replacing/keep version/Apple rejected), ios (boolean), android (boolean), profile (\"production\" | \"preview\" | \"development\", default \"production\"), summary (1 short sentence confirming what you configured). If the user only wants to check/lint without building, set ios:false and android:false.', input: $json.userMessage }) }}",
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111107",
        name: "Gemini AI Intent Parser",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [1200, 430],
      },
      {
        parameters: {
          jsCode: PARSE_AI_INTENT_CODE,
        },
        id: "11111111-1111-4111-8111-111111111108",
        name: "Build AI Pre-Filled Menu",
        type: "n8n-nodes-base.code",
        typeVersion: 2,
        position: [1440, 430],
      },
      {
        parameters: {
          method: "POST",
          url: "=https://api.telegram.org/bot{{ $json.telegramBotToken }}/sendMessage",
          sendBody: true,
          specifyBody: "json",
          jsonBody:
            "={{ JSON.stringify({ chat_id: $json.chatId, text: $json.text, parse_mode: 'Markdown', reply_markup: $json.reply_markup }) }}",
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111109",
        name: "Send AI Pre-Filled Checkboxes",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [1680, 430],
      },
      {
        parameters: {
          method: "POST",
          url: "=https://api.github.com/repos/{{ $json.cfg.githubOwner }}/{{ $json.cfg.githubRepo }}/actions/workflows/expo-release-pilot.yml/dispatches",
          sendHeaders: true,
          headerParameters: {
            parameters: [
              {
                name: "Authorization",
                value: "=Bearer {{ $json.cfg.githubToken }}",
              },
              {
                name: "Accept",
                value: "application/vnd.github+json",
              },
              {
                name: "X-GitHub-Api-Version",
                value: "2022-11-28",
              },
            ],
          },
          sendBody: true,
          specifyBody: "json",
          jsonBody:
            "={{ JSON.stringify({ ref: $json.cfg.githubRef || 'main', inputs: $json.dispatchInputs }) }}",
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111110",
        name: "Trigger GitHub Actions Workflow",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [1200, 600],
      },
      {
        parameters: {
          method: "POST",
          url: "=https://api.telegram.org/bot{{ $('Parse Telegram Event').first().json.cfg.telegramBotToken }}/sendMessage",
          sendBody: true,
          specifyBody: "json",
          jsonBody:
            "={{ JSON.stringify({ chat_id: $('Parse Telegram Event').first().json.chatId, parse_mode: 'Markdown', text: '⏳ *Dispatched Expo Release Pilot* on `' + $('Parse Telegram Event').first().json.cfg.githubOwner + '/' + $('Parse Telegram Event').first().json.cfg.githubRepo + '`!\\n\\n• Platforms: `' + $('Parse Telegram Event').first().json.dispatchInputs.platforms + '`\\n• Mode: `' + ($('Parse Telegram Event').first().json.dispatchInputs.is_updating === 'true' ? 'UPDATING (bump version)' : 'REPLACING (keep version)') + '`\\n\\nI will send the native-lint report & EAS Build links here once finished.' }) }}",
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111111",
        name: "Confirm Dispatch in Telegram",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [1450, 600],
      },
      {
        parameters: {
          httpMethod: "POST",
          path: "expo-pilot-callback",
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111112",
        name: "GitHub Actions Callback Webhook",
        type: "n8n-nodes-base.webhook",
        typeVersion: 2,
        position: [200, 820],
        webhookId: "expo-pilot-github-callback",
      },
      {
        parameters: {
          assignments: {
            assignments: [
              {
                id: "cb-cfg-1",
                name: "telegramBotToken",
                value: "={{ $env.TELEGRAM_BOT_TOKEN || 'REPLACE_WITH_TELEGRAM_BOT_TOKEN' }}",
                type: "string",
              },
              {
                id: "cb-cfg-2",
                name: "defaultTelegramChatId",
                value: "={{ $env.DEFAULT_TELEGRAM_CHAT_ID || '' }}",
                type: "string",
              },
            ],
          },
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111113",
        name: "Callback Config",
        type: "n8n-nodes-base.set",
        typeVersion: 3.4,
        position: [430, 820],
      },
      {
        parameters: {
          jsCode: FORMAT_CALLBACK_REPORT_CODE,
        },
        id: "11111111-1111-4111-8111-111111111114",
        name: "Format Build & Lint Report",
        type: "n8n-nodes-base.code",
        typeVersion: 2,
        position: [660, 820],
      },
      {
        parameters: {
          method: "POST",
          url: "=https://api.telegram.org/bot{{ $json.telegramBotToken }}/sendMessage",
          sendBody: true,
          specifyBody: "json",
          jsonBody:
            "={{ JSON.stringify({ chat_id: $json.chatId, text: $json.text, parse_mode: 'Markdown', reply_markup: $json.reply_markup }) }}",
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111115",
        name: "Send Final Report to Telegram",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [900, 820],
      },
      {
        parameters: {
          method: "POST",
          url: "=https://api.telegram.org/bot{{ $json.telegramBotToken || $json.cfg.telegramBotToken }}/answerCallbackQuery",
          sendBody: true,
          specifyBody: "json",
          jsonBody: "={{ JSON.stringify({ callback_query_id: $json.callbackQueryId }) }}",
          options: {},
        },
        id: "11111111-1111-4111-8111-111111111116",
        name: "Ack Telegram Button Tap",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [1200, 350],
      },
    ],
    connections: {
      "Telegram Trigger": {
        main: [[{ node: "Workflow Config", type: "main", index: 0 }]],
      },
      "Workflow Config": {
        main: [[{ node: "Parse Telegram Event", type: "main", index: 0 }]],
      },
      "Parse Telegram Event": {
        main: [[{ node: "Route Action", type: "main", index: 0 }]],
      },
      "Route Action": {
        main: [
          [{ node: "Send Interactive Checkboxes", type: "main", index: 0 }],
          [
            { node: "Update Checkboxes In-Place", type: "main", index: 0 },
            { node: "Ack Telegram Button Tap", type: "main", index: 0 },
          ],
          [{ node: "Gemini AI Intent Parser", type: "main", index: 0 }],
          [
            { node: "Trigger GitHub Actions Workflow", type: "main", index: 0 },
            { node: "Ack Telegram Button Tap", type: "main", index: 0 },
          ],
        ],
      },
      "Gemini AI Intent Parser": {
        main: [[{ node: "Build AI Pre-Filled Menu", type: "main", index: 0 }]],
      },
      "Build AI Pre-Filled Menu": {
        main: [[{ node: "Send AI Pre-Filled Checkboxes", type: "main", index: 0 }]],
      },
      "Trigger GitHub Actions Workflow": {
        main: [[{ node: "Confirm Dispatch in Telegram", type: "main", index: 0 }]],
      },
      "GitHub Actions Callback Webhook": {
        main: [[{ node: "Callback Config", type: "main", index: 0 }]],
      },
      "Callback Config": {
        main: [[{ node: "Format Build & Lint Report", type: "main", index: 0 }]],
      },
      "Format Build & Lint Report": {
        main: [[{ node: "Send Final Report to Telegram", type: "main", index: 0 }]],
      },
    },
    settings: {
      executionOrder: "v1",
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outDir = join(ROOT_DIR, "n8n");
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, "telegram-expo-pilot.workflow.json");
  writeFileSync(outFile, `${JSON.stringify(buildN8nWorkflowJson(), null, 2)}\n`, "utf8");
  console.log(`Generated ${outFile}`);
}
