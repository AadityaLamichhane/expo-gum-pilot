#!/usr/bin/env node
/**
 * Non-Deterministic Change Checker for Expo / React Native
 *
 * Runs two complementary layers on incoming changes (`baseRef` → `targetRef`):
 * 1. Local Static / Doctor Tooling (when installed in target repo):
 *    • `npx --no-install expo-doctor`
 *    • `npx --no-install tsc --noEmit`
 *    • `npm run lint` (if defined in target repo's package.json)
 * 2. Gemini AI Crash & Logic Diff Review (`@google/genai` Interactions API, `gemini-helium`):
 *    • Reviews the incoming JS/TS/config diff for non-deterministic runtime crashes:
 *      unguarded native module calls, null/undefined payload dereferences, Reanimated
 *      worklet UI-thread crashes, React Hook rules violations, navigation route param
 *      mismatches, and storage schema migration issues.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runGit } from "./git-upstream.mjs";

const MAX_DIFF_CHARS = 45_000;

function runOptionalTool(label, cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    timeout: 120_000,
  });
  const output = `${res.stdout || ""}\n${res.stderr || ""}`.trim();
  return {
    tool: label,
    status: res.status === 0 ? "passed" : "failed",
    exitCode: res.status ?? 1,
    summary: output.split(/\r?\n/).slice(-12).join("\n"),
  };
}

export function runLocalProjectChecks(repoDir) {
  const results = [];
  const pkgPath = join(repoDir, "package.json");
  const pkg = existsSync(pkgPath)
    ? JSON.parse(readFileSync(pkgPath, "utf8"))
    : null;

  // 1. Expo Doctor
  const hasExpoDoctor =
    existsSync(join(repoDir, "node_modules", ".bin", "expo-doctor")) ||
    Boolean(pkg?.devDependencies?.["expo-doctor"] && existsSync(join(repoDir, "node_modules")));
  if (hasExpoDoctor) {
    results.push(
      runOptionalTool("expo-doctor", "npx", ["--no-install", "expo-doctor"], repoDir)
    );
  } else {
    results.push({
      tool: "expo-doctor",
      status: "skipped",
      summary: "expo-doctor not installed in local node_modules",
    });
  }

  // 2. TypeScript check
  const hasTsConfig = existsSync(join(repoDir, "tsconfig.json"));
  const hasTsc = existsSync(join(repoDir, "node_modules", ".bin", "tsc"));
  if (hasTsConfig && hasTsc) {
    results.push(
      runOptionalTool("typescript (tsc --noEmit)", "npx", ["--no-install", "tsc", "--noEmit"], repoDir)
    );
  } else {
    results.push({
      tool: "typescript (tsc --noEmit)",
      status: "skipped",
      summary: hasTsConfig
        ? "typescript binary not installed in node_modules"
        : "No tsconfig.json found",
    });
  }

  // 3. ESLint / project lint script
  if (pkg?.scripts?.lint && existsSync(join(repoDir, "node_modules"))) {
    results.push(runOptionalTool("npm run lint", "npm", ["run", "lint"], repoDir));
  } else {
    results.push({
      tool: "eslint (npm run lint)",
      status: "skipped",
      summary: pkg?.scripts?.lint
        ? "node_modules not installed"
        : "No 'lint' script in package.json",
    });
  }

  return results;
}

export async function runGeminiDiffReview(repoDir, baseRef, targetRef) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  if (!apiKey) {
    return {
      executed: false,
      riskLevel: "SKIPPED",
      reason:
        "GEMINI_API_KEY is not set. Export GEMINI_API_KEY to enable Gemini AI diff crash analysis.",
    };
  }

  const mergeBase =
    runGit(repoDir, ["merge-base", baseRef, targetRef], { allowFail: true }) || baseRef;

  const rawDiff =
    runGit(
      repoDir,
      [
        "diff",
        `${mergeBase}..${targetRef}`,
        "--",
        ".",
        ":(exclude)package-lock.json",
        ":(exclude)yarn.lock",
        ":(exclude)pnpm-lock.yaml",
        ":(exclude)ios/Pods/**",
      ],
      { allowFail: true }
    ) || "";

  if (!rawDiff.trim()) {
    return {
      executed: true,
      riskLevel: "LOW",
      summary: "No code diff between current branch base and target branch.",
    };
  }

  const truncatedDiff =
    rawDiff.length > MAX_DIFF_CHARS
      ? `${rawDiff.slice(0, MAX_DIFF_CHARS)}\n\n[...diff truncated at ${MAX_DIFF_CHARS} chars...]`
      : rawDiff;

  const { GoogleGenAI } = await import("@google/genai");
  const client = new GoogleGenAI({ apiKey });
  const model = process.env.GEMINI_MODEL || "gemini-helium";

  const systemInstruction = [
    "You are a senior Expo and React Native release engineer reviewing an incoming git diff before building iOS and Android releases.",
    "Focus ONLY on non-deterministic runtime crash risks and subtle regressions:",
    "1. Unguarded native module calls or platform-specific APIs missing Platform.OS / optional chaining guards.",
    "2. Null/undefined dereferencing in API responses, AsyncStorage/MMKV state, or navigation route.params.",
    "3. React Hooks rule violations, infinite useEffect loops, or Reanimated worklet thread errors.",
    "4. Breaking environment variable expectations (EXPO_PUBLIC_*).",
    "Start your response with 'RISK_LEVEL: LOW', 'RISK_LEVEL: MEDIUM', or 'RISK_LEVEL: HIGH' on line 1, followed by up to 5 concise bullet points.",
  ].join("\n");

  const interaction = await client.interactions.create({
    model,
    system_instruction: systemInstruction,
    input: `Review this incoming Expo git diff (${mergeBase.slice(0, 7)}..${targetRef}):\n\n\`\`\`diff\n${truncatedDiff}\n\`\`\``,
  });

  const text = (interaction.output_text || "").trim();
  const match = text.match(/RISK_LEVEL:\s*(LOW|MEDIUM|HIGH)/i);
  const riskLevel = match ? match[1].toUpperCase() : "MEDIUM";

  return {
    executed: true,
    model,
    riskLevel,
    summary: text,
  };
}

export async function runNonDeterministicChecks(
  repoDir,
  {
    baseRef = "HEAD",
    targetRef = "upstream/development",
    skipLocalTools = false,
    skipAi = false,
  } = {}
) {
  const resolvedDir = resolve(repoDir);
  const resolvedTarget =
    runGit(resolvedDir, ["rev-parse", "--verify", targetRef], { allowFail: true })
      ? targetRef
      : runGit(resolvedDir, ["rev-parse", "--verify", "origin/development"], { allowFail: true })
        ? "origin/development"
        : targetRef;

  const toolChecks = skipLocalTools ? [] : runLocalProjectChecks(resolvedDir);
  let aiReview;
  if (skipAi) {
    aiReview = { executed: false, riskLevel: "SKIPPED", reason: "Skipped via --skip-ai" };
  } else {
    try {
      aiReview = await runGeminiDiffReview(resolvedDir, baseRef, resolvedTarget);
    } catch (err) {
      aiReview = {
        executed: false,
        riskLevel: "ERROR",
        reason: `Gemini API call failed: ${err.message}`,
      };
    }
  }

  const failedTools = toolChecks.filter((t) => t.status === "failed");
  const hasHighRisk = failedTools.length > 0 || aiReview.riskLevel === "HIGH";

  return {
    repoDir: resolvedDir,
    baseRef,
    targetRef: resolvedTarget,
    overallStatus: hasHighRisk ? "ATTENTION_REQUIRED" : "OK",
    toolChecks,
    aiReview,
  };
}

export function formatNonDeterministicReport(report) {
  const lines = [];
  lines.push(`Non-Deterministic Checks: ${report.baseRef} → ${report.targetRef}`);
  lines.push("");

  for (const check of report.toolChecks) {
    const icon =
      check.status === "passed" ? "✅" : check.status === "failed" ? "❌" : "⏭️ ";
    lines.push(`  ${icon} ${check.tool}: ${check.status.toUpperCase()}`);
    if (check.status === "failed" && check.summary) {
      for (const l of check.summary.split("\n")) {
        lines.push(`     ${l}`);
      }
    } else if (check.status === "skipped") {
      lines.push(`     (${check.summary})`);
    }
  }

  lines.push("");
  if (report.aiReview.executed) {
    const riskIcon =
      report.aiReview.riskLevel === "HIGH"
        ? "🚨"
        : report.aiReview.riskLevel === "MEDIUM"
          ? "⚠️ "
          : "✅";
    lines.push(
      `  ${riskIcon} Gemini AI Diff Analysis (${report.aiReview.model}) — Risk: ${report.aiReview.riskLevel}`
    );
    for (const l of report.aiReview.summary.split("\n")) {
      lines.push(`     ${l}`);
    }
  } else {
    lines.push(`  ℹ️  Gemini AI Diff Analysis: ${report.aiReview.reason}`);
  }

  return lines.join("\n");
}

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
  const skipLocalTools = args.includes("--skip-tools");
  const skipAi = args.includes("--skip-ai");
  const asJson = args.includes("--json");

  runNonDeterministicChecks(repoDir, {
    baseRef,
    targetRef,
    skipLocalTools,
    skipAi,
  })
    .then((report) => {
      if (asJson) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatNonDeterministicReport(report));
      }
    })
    .catch((err) => {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    });
}
