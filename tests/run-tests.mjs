#!/usr/bin/env node
/**
 * End-to-End Test Suite for expo-gum-pilot
 *
 * Verifies:
 *  1. Upstream `development` branch fetch & divergence calculation
 *  2. Deterministic native-change linter:
 *     - Pure-JS changes (`zod`, JS screen edits) -> `SAFE_JS_ONLY`
 *     - Breaking native changes (`expo-camera` in package.json, `expo.plugins` & `android.permissions` in app.json, `ios/` file) -> `NATIVE_REBUILD_REQUIRED`
 *  3. Updating (`true`) vs. Replacing (`false`) Expo version strategy (`expo.version`, `android.versionCode`, `ios.buildNumber`)
 *  4. `--ci --json` headless workflow execution
 *  5. Interactive Charm `gum` CLI UI driven inside a real pseudo-TTY (`--dry-run`)
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { fetchUpstreamBranch, runGit } from "../src/git-upstream.mjs";
import {
  FORMAT_CALLBACK_REPORT_CODE,
  PARSE_AI_INTENT_CODE,
  PARSE_TELEGRAM_EVENT_CODE,
  buildN8nWorkflowJson,
} from "../src/n8n-workflow-builder.mjs";
import { runDeterministicNativeLint } from "../src/native-lint.mjs";
import {
  buildTelegramMenuPayload,
  decodeAndApplyCallback,
  defaultPilotState,
  encodeCallbackData,
} from "../src/telegram-state.mjs";
import { applyVersionStrategy, readCurrentExpoVersions } from "../src/version-manager.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PILOT_ROOT = resolve(__dirname, "..");

function createFixtureRepos() {
  const sandbox = mkdtempSync(join(tmpdir(), "expo-pilot-test-"));
  const upstreamBare = join(sandbox, "upstream.git");
  const upstreamWork = join(sandbox, "upstream-work");
  const localFork = join(sandbox, "local-fork");

  execFileSync("git", ["init", "--bare", upstreamBare]);
  execFileSync("git", ["clone", upstreamBare, upstreamWork], { stdio: "ignore" });

  for (const dir of [upstreamWork]) {
    runGit(dir, ["config", "user.email", "test@example.com"]);
    runGit(dir, ["config", "user.name", "Test User"]);
  }

  writeFileSync(
    join(upstreamWork, "package.json"),
    JSON.stringify(
      {
        name: "sample-expo-app",
        version: "1.2.0",
        dependencies: {
          expo: "~52.0.0",
          react: "18.3.1",
          "react-native": "0.76.5",
          "expo-status-bar": "~2.0.0",
        },
      },
      null,
      2
    )
  );

  writeFileSync(
    join(upstreamWork, "app.json"),
    JSON.stringify(
      {
        expo: {
          name: "SampleApp",
          slug: "sample-app",
          version: "1.2.0",
          ios: {
            bundleIdentifier: "com.example.sample",
            buildNumber: "7",
          },
          android: {
            package: "com.example.sample",
            versionCode: 7,
            permissions: ["INTERNET"],
          },
          plugins: ["expo-router"],
        },
      },
      null,
      2
    )
  );

  writeFileSync(
    join(upstreamWork, "eas.json"),
    JSON.stringify(
      {
        build: {
          production: {},
          preview: { distribution: "internal" },
          development: { developmentClient: true },
        },
      },
      null,
      2
    )
  );

  mkdirSync(join(upstreamWork, "src"), { recursive: true });
  writeFileSync(join(upstreamWork, "src", "App.tsx"), "export default function App() { return null; }\n");

  runGit(upstreamWork, ["checkout", "-B", "development"]);
  runGit(upstreamWork, ["add", "."]);
  runGit(upstreamWork, ["commit", "-m", "chore: initial expo app"]);
  runGit(upstreamWork, ["push", "-u", "origin", "development"]);

  // Clone local fork and configure `upstream` remote pointing to upstreamBare
  execFileSync("git", ["clone", "-b", "development", upstreamBare, localFork], {
    stdio: "ignore",
  });
  runGit(localFork, ["config", "user.email", "dev@example.com"]);
  runGit(localFork, ["config", "user.name", "Local Dev"]);
  runGit(localFork, ["remote", "add", "upstream", upstreamBare]);

  return { sandbox, upstreamBare, upstreamWork, localFork };
}

async function main() {
  const { sandbox, upstreamWork, localFork } = createFixtureRepos();
  try {
    console.log("1️⃣  Testing pure-JS upstream commit on development...");
    const pkgJs = JSON.parse(readFileSync(join(upstreamWork, "package.json"), "utf8"));
    pkgJs.dependencies.zod = "^3.23.8";
    pkgJs.dependencies["@react-navigation/native"] = "^7.0.0";
    writeFileSync(join(upstreamWork, "package.json"), JSON.stringify(pkgJs, null, 2));
    writeFileSync(
      join(upstreamWork, "src", "App.tsx"),
      "export default function App() { console.log('pure js update'); return null; }\n"
    );
    runGit(upstreamWork, ["commit", "-am", "feat: add zod validation and js UI copy"]);
    runGit(upstreamWork, ["push", "origin", "development"]);

    const fetchInfo1 = fetchUpstreamBranch(localFork, { branch: "development" });
    assert.equal(fetchInfo1.remote, "upstream");
    assert.equal(fetchInfo1.behind, 1);

    const lintSafe = runDeterministicNativeLint(localFork, {
      baseRef: "HEAD",
      targetRef: "upstream/development",
      skipFingerprint: true,
    });
    assert.equal(lintSafe.verdict, "SAFE_JS_ONLY");
    assert.equal(lintSafe.breakingCount, 0);
    assert.equal(lintSafe.jsOnlyDependencyChanges.length, 2);
    console.log("   ✅ Pure-JS changes accurately classified as SAFE_JS_ONLY");

    console.log("2️⃣  Testing breaking native changes on upstream/development...");
    const pkgNative = JSON.parse(readFileSync(join(upstreamWork, "package.json"), "utf8"));
    pkgNative.dependencies["expo-camera"] = "~16.0.0";
    pkgNative.dependencies["@shopify/react-native-skia"] = "1.5.0";
    writeFileSync(join(upstreamWork, "package.json"), JSON.stringify(pkgNative, null, 2));

    const appNative = JSON.parse(readFileSync(join(upstreamWork, "app.json"), "utf8"));
    appNative.expo.plugins.push("expo-camera");
    appNative.expo.android.permissions.push("CAMERA");
    writeFileSync(join(upstreamWork, "app.json"), JSON.stringify(appNative, null, 2));

    mkdirSync(join(upstreamWork, "ios"), { recursive: true });
    writeFileSync(join(upstreamWork, "ios", "Podfile"), "platform :ios, '15.1'\n");

    runGit(upstreamWork, ["add", "."]);
    runGit(upstreamWork, ["commit", "-m", "feat: add expo-camera, skia, permissions, and Podfile"]);
    runGit(upstreamWork, ["push", "origin", "development"]);

    fetchUpstreamBranch(localFork, { branch: "development" });
    const lintBreaking = runDeterministicNativeLint(localFork, {
      baseRef: "HEAD",
      targetRef: "upstream/development",
      skipFingerprint: true,
    });
    assert.equal(lintBreaking.verdict, "NATIVE_REBUILD_REQUIRED");
    assert.ok(lintBreaking.breakingCount >= 4, `Expected >= 4 breaking findings, got ${lintBreaking.breakingCount}`);
    console.log(
      `   ✅ Breaking native changes caught (${lintBreaking.breakingCount} native findings)`
    );

    console.log("3️⃣  Testing Replacing (Updating=false) vs. Updating (Updating=true) version manager...");
    const rep = applyVersionStrategy(localFork, {
      updating: false,
      platforms: ["android", "ios"],
    });
    assert.equal(rep.mode, "replacing");
    assert.equal(rep.changed, false);
    assert.equal(readCurrentExpoVersions(localFork).androidVersionCode, 7);

    const updAndroidOnly = applyVersionStrategy(localFork, {
      updating: true,
      platforms: ["android"],
    });
    assert.equal(updAndroidOnly.mode, "updating");
    assert.equal(updAndroidOnly.after.version, "1.2.1");
    assert.equal(updAndroidOnly.after.androidVersionCode, 8);
    assert.equal(updAndroidOnly.after.iosBuildNumber, "7"); // iOS untouched when building Android only!

    const updBoth = applyVersionStrategy(localFork, {
      updating: true,
      platforms: ["android", "ios"],
    });
    assert.equal(updBoth.after.version, "1.2.2");
    assert.equal(updBoth.after.androidVersionCode, 9);
    assert.equal(updBoth.after.iosBuildNumber, "8");
    console.log("   ✅ Updating vs. Replacing version logic verified");

    console.log("4️⃣  Testing headless --ci --json mode...");
    const ciJsonRaw = execFileSync(
      join(PILOT_ROOT, "bin", "expo-pilot"),
      ["--ci", "--json", "--repo", localFork, "--no-fetch"],
      { encoding: "utf8" }
    );
    const ciReport = JSON.parse(ciJsonRaw);
    assert.equal(ciReport.fetch.targetRef, "upstream/development");
    assert.equal(ciReport.deterministicNativeLint.verdict, "NATIVE_REBUILD_REQUIRED");
    console.log("   ✅ Headless --ci --json output verified");

    console.log("5️⃣  Testing interactive Charm Gum CLI inside a real pseudo-TTY (--dry-run)...");
    const ptyOut = execFileSync(
      "python3",
      [
        "-c",
        `
import os, pty, subprocess, time, select

master, slave = pty.openpty()
env = dict(os.environ, TERM="xterm-256color")
cmd = [${JSON.stringify(join(PILOT_ROOT, "bin", "expo-pilot"))}, "--repo", ${JSON.stringify(localFork)}, "--dry-run", "--no-fetch"]
p = subprocess.Popen(cmd, stdin=slave, stdout=slave, stderr=slave, close_fds=True, env=env)
os.close(slave)

triggers = [
    b"Select verification steps",
    b"Use Space to select Android",
    b"Version Strategy",
    b"Select EAS Build profile",
]
idx = 0
buf = b""
deadline = time.time() + 20

while time.time() < deadline:
    r, _, _ = select.select([master], [], [], 0.1)
    if r:
        try:
            chunk = os.read(master, 8192)
            if not chunk:
                break
            buf += chunk
        except OSError:
            break
    if idx < len(triggers) and triggers[idx] in buf:
        time.sleep(0.35)
        os.write(master, b"\\r")
        idx += 1
    if p.poll() is not None:
        # Drain remaining output
        while True:
            r2, _, _ = select.select([master], [], [], 0.05)
            if not r2:
                break
            try:
                c2 = os.read(master, 8192)
                if not c2:
                    break
                buf += c2
            except OSError:
                break
        break

if p.poll() is None:
    p.kill()
    text = buf.decode("utf-8", errors="replace")
    raise RuntimeError(f"Timed out at trigger idx={idx}. Output so far:\\n{text}")

p.wait(timeout=5)
os.close(master)
text = buf.decode("utf-8", errors="replace")
assert p.returncode == 0, f"Non-zero exit {p.returncode}:\\n{text}"
assert "Ready to Build" in text, f"Missing Ready to Build banner:\\n{text}"
assert "npx eas-cli build --platform all --profile production" in text, f"Missing EAS command:\\n{text}"
print("   ✅ Interactive Gum CLI PTY workflow completed cleanly (rc=0)")
`,
      ],
      { encoding: "utf8" }
    );
    console.log(ptyOut.trim());

    console.log("6️⃣  Testing Telegram inline checkbox state machine & n8n workflow Code nodes...");
    const initSt = defaultPilotState();
    const menuPayload = buildTelegramMenuPayload(initSt);
    for (const row of menuPayload.reply_markup.inline_keyboard) {
      for (const btn of row) {
        assert.ok(
          Buffer.byteLength(btn.callback_data, "utf8") <= 64,
          `Telegram callback_data exceeds 64 bytes: ${btn.callback_data}`
        );
      }
    }
    // Toggle Updating -> Replacing (`t3`) and uncheck iOS (`t4`)
    const afterT3 = decodeAndApplyCallback(encodeCallbackData(initSt, "t3"));
    assert.equal(afterT3.action, "edit");
    assert.equal(afterT3.state.updating, false);
    const afterT4 = decodeAndApplyCallback(encodeCallbackData(afterT3.state, "t4"));
    assert.equal(afterT4.state.ios, false);
    assert.equal(afterT4.state.android, true);

    // Validate n8n workflow JSON structure & execute embedded n8n Code nodes
    const wf = buildN8nWorkflowJson();
    assert.ok(Array.isArray(wf.nodes) && wf.nodes.length >= 14);
    const savedWf = JSON.parse(
      readFileSync(join(PILOT_ROOT, "n8n", "telegram-expo-pilot.workflow.json"), "utf8")
    );
    assert.equal(savedWf.nodes.length, wf.nodes.length);

    const mockCfg = {
      telegramBotToken: "123:TEST",
      githubOwner: "AadityaLamichhane",
      githubRepo: "Mobile",
      githubRef: "main",
      upstreamBranch: "development",
      githubToken: "ghp_test",
      geminiApiKey: "gem_test",
      allowedTelegramUserId: "999",
    };

    const runParseNode = new Function("$", PARSE_TELEGRAM_EVENT_CODE);
    // Test natural language routing
    const nlRes = runParseNode((nodeName) => ({
      first: () => ({
        json:
          nodeName === "Telegram Trigger"
            ? { message: { chat: { id: 777 }, message_id: 10, from: { id: 999 }, text: "fetch dev, keep version since Apple rejected, build ios only" } }
            : mockCfg,
      }),
    }));
    assert.equal(nlRes[0].json.route, "ai_parse");

    // Test AI intent parser Code node
    const runAiNode = new Function("$", "$input", PARSE_AI_INTENT_CODE);
    const aiMenuRes = runAiNode(
      () => ({ first: () => nlRes[0] }),
      {
        first: () => ({
          json: {
            output_text: JSON.stringify({
              fetch: true,
              deterministic: true,
              nondeterministic: false,
              updating: false,
              ios: true,
              android: false,
              profile: "production",
              summary: "Configured iOS-only Replacing build without version bump.",
            }),
          },
        }),
      }
    );
    assert.ok(aiMenuRes[0].json.text.includes("REPLACING"));
    assert.ok(aiMenuRes[0].json.text.includes("iOS only"));

    // Test callback Launch dispatch (`ep:110010:p:run` -> iOS only, Replacing)
    const dispatchRes = runParseNode((nodeName) => ({
      first: () => ({
        json:
          nodeName === "Telegram Trigger"
            ? {
                callback_query: {
                  id: "cb_1",
                  from: { id: 999 },
                  data: "ep:110010:p:run",
                  message: { chat: { id: 777 }, message_id: 11 },
                },
              }
            : mockCfg,
      }),
    }));
    assert.equal(dispatchRes[0].json.route, "dispatch_github");
    assert.equal(dispatchRes[0].json.dispatchInputs.is_updating, "false");
    assert.equal(dispatchRes[0].json.dispatchInputs.platforms, "ios");

    // Test callback report formatter Code node
    const runCallbackNode = new Function("$", "$input", FORMAT_CALLBACK_REPORT_CODE);
    const cbReport = runCallbackNode(
      () => ({ first: () => ({ json: { telegramBotToken: "123:TEST", defaultTelegramChatId: "777" } }) }),
      {
        first: () => ({
          json: {
            body: {
              status: "success",
              repository: "AadityaLamichhane/Mobile",
              branch: "main",
              telegramChatId: "777",
              runUrl: "https://github.com/AadityaLamichhane/Mobile/actions/runs/1",
              fetch: { targetRef: "upstream/development", behind: 3 },
              nativeLint: { verdict: "NATIVE_REBUILD_REQUIRED", findings: [{ category: "package.json", subject: "expo-camera" }] },
              nonDeterministic: { overallStatus: "OK", aiReview: { executed: true, riskLevel: "LOW" } },
              version: { mode: "updating", before: { version: "1.2.0", androidVersionCode: 7, iosBuildNumber: "7" }, after: { version: "1.2.1", androidVersionCode: 8, iosBuildNumber: "8" } },
              easBuilds: [{ platform: "ANDROID", buildDetailsPageUrl: "https://expo.dev/accounts/demo/builds/123" }],
            },
          },
        }),
      }
    );
    assert.ok(cbReport[0].json.text.includes("NATIVE_REBUILD_REQUIRED"));
    assert.equal(cbReport[0].json.reply_markup.inline_keyboard.length, 2);
    console.log("   ✅ Telegram inline checkboxes & all n8n Code nodes verified");

    console.log("7️⃣  Testing --init-github-action workflow installer...");
    execFileSync(
      join(PILOT_ROOT, "bin", "expo-pilot"),
      ["--init-github-action", "--repo", localFork],
      { encoding: "utf8" }
    );
    assert.ok(
      existsSync(join(localFork, ".github", "workflows", "expo-release-pilot.yml")),
      "Expected .github/workflows/expo-release-pilot.yml to be created"
    );
    console.log("   ✅ --init-github-action installed workflow cleanly");

    console.log("\n🎉 All 7 test suites passed!");
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
