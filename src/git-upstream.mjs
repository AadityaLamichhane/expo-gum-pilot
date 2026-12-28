#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Run a git command safely inside `repoDir` and return trimmed stdout.
 */
export function runGit(repoDir, args, { allowFail = false } = {}) {
  try {
    return execFileSync("git", args, {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (err) {
    if (allowFail) return null;
    const stderr = err.stderr ? String(err.stderr).trim() : err.message;
    throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
  }
}

/**
 * Detect the upper origin ("upstream") remote for a forked Expo repository.
 * Priority:
 *  1. Explicit `--remote <name>` / `UPSTREAM_REMOTE`
 *  2. Existing `upstream` git remote
 *  3. Auto-discover GitHub fork parent via `gh repo view --json isFork,parent`
 *     (and optionally register `upstream` remote when `autoAddUpstream` is true)
 *  4. Fallback to `origin`
 */
export function detectUpstreamRemote(
  repoDir,
  { preferredRemote = process.env.UPSTREAM_REMOTE || "", autoAddUpstream = true } = {}
) {
  const remotesRaw = runGit(repoDir, ["remote"], { allowFail: true });
  if (remotesRaw === null) {
    throw new Error(`Not a git repository: ${repoDir}`);
  }
  const remotes = remotesRaw.split(/\r?\n/).filter(Boolean);

  if (preferredRemote && remotes.includes(preferredRemote)) {
    return {
      remote: preferredRemote,
      url: runGit(repoDir, ["remote", "get-url", preferredRemote], { allowFail: true }),
      source: "explicit",
      addedRemote: false,
    };
  }

  if (remotes.includes("upstream")) {
    return {
      remote: "upstream",
      url: runGit(repoDir, ["remote", "get-url", "upstream"], { allowFail: true }),
      source: "existing-upstream",
      addedRemote: false,
    };
  }

  // Attempt to auto-detect fork parent from GitHub CLI (`gh`)
  try {
    const ghJson = execFileSync(
      "gh",
      ["repo", "view", "--json", "isFork,parent"],
      {
        cwd: repoDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }
    ).trim();
    const parsed = JSON.parse(ghJson);
    if (parsed?.isFork && parsed?.parent?.owner?.login && parsed?.parent?.name) {
      const parentSlug = `${parsed.parent.owner.login}/${parsed.parent.name}`;
      const originUrl = remotes.includes("origin")
        ? runGit(repoDir, ["remote", "get-url", "origin"], { allowFail: true }) || ""
        : "";
      const useSsh = originUrl.startsWith("git@github.com:");
      const parentUrl = useSsh
        ? `git@github.com:${parentSlug}.git`
        : `https://github.com/${parentSlug}.git`;

      if (autoAddUpstream) {
        runGit(repoDir, ["remote", "add", "upstream", parentUrl]);
        return {
          remote: "upstream",
          url: parentUrl,
          parentSlug,
          source: "github-fork-parent",
          addedRemote: true,
        };
      }
    }
  } catch {
    // gh not installed, offline, or not a GitHub fork — fall back cleanly
  }

  if (remotes.includes("origin")) {
    return {
      remote: "origin",
      url: runGit(repoDir, ["remote", "get-url", "origin"], { allowFail: true }),
      source: "fallback-origin",
      addedRemote: false,
    };
  }

  if (remotes.length > 0) {
    const first = remotes[0];
    return {
      remote: first,
      url: runGit(repoDir, ["remote", "get-url", first], { allowFail: true }),
      source: "first-available",
      addedRemote: false,
    };
  }

  throw new Error("No git remotes configured in repository.");
}

/**
 * Fetch target branch (default `development`) from the upstream remote and summarize divergence.
 */
export function fetchUpstreamBranch(
  repoDir,
  {
    remote,
    branch = process.env.UPSTREAM_BRANCH || "development",
    autoAddUpstream = true,
    skipNetworkFetch = false,
  } = {}
) {
  const resolvedDir = resolve(repoDir);
  if (!existsSync(resolvedDir)) {
    throw new Error(`Repository path does not exist: ${resolvedDir}`);
  }

  const remoteInfo = detectUpstreamRemote(resolvedDir, {
    preferredRemote: remote,
    autoAddUpstream,
  });

  if (!skipNetworkFetch) {
    runGit(resolvedDir, ["fetch", remoteInfo.remote, branch]);
  }

  const targetRef = `${remoteInfo.remote}/${branch}`;
  const targetSha = runGit(resolvedDir, ["rev-parse", "--verify", targetRef], {
    allowFail: true,
  });
  if (!targetSha) {
    throw new Error(
      `Ref '${targetRef}' was not found. Make sure branch '${branch}' exists on remote '${remoteInfo.remote}'.`
    );
  }

  const headSha = runGit(resolvedDir, ["rev-parse", "HEAD"]);
  const currentBranch =
    runGit(resolvedDir, ["symbolic-ref", "--short", "HEAD"], { allowFail: true }) ||
    runGit(resolvedDir, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true }) ||
    "HEAD";
  const mergeBase =
    runGit(resolvedDir, ["merge-base", "HEAD", targetRef], { allowFail: true }) || headSha;

  const counts = runGit(
    resolvedDir,
    ["rev-list", "--left-right", "--count", `HEAD...${targetRef}`],
    { allowFail: true }
  );
  let ahead = 0;
  let behind = 0;
  if (counts) {
    const [a, b] = counts.split(/\s+/).map((n) => Number.parseInt(n, 10) || 0);
    ahead = a;
    behind = b;
  }

  const incomingCommitsRaw = runGit(
    resolvedDir,
    ["log", "--oneline", "--no-decorate", "-n", "15", `HEAD..${targetRef}`],
    { allowFail: true }
  );
  const incomingCommits = incomingCommitsRaw
    ? incomingCommitsRaw.split(/\r?\n/).filter(Boolean)
    : [];

  return {
    repoDir: resolvedDir,
    currentBranch,
    headSha,
    remote: remoteInfo.remote,
    remoteUrl: remoteInfo.url,
    remoteSource: remoteInfo.source,
    addedUpstreamRemote: remoteInfo.addedRemote,
    branch,
    targetRef,
    targetSha,
    mergeBase,
    ahead,
    behind,
    incomingCommits,
  };
}

// CLI entrypoint when invoked directly:
// node src/git-upstream.mjs [--repo /path] [--remote upstream] [--branch development] [--no-fetch] [--json]
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const getFlag = (name, fallback) => {
    const idx = args.indexOf(name);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
  };
  const repoDir = getFlag("--repo", process.cwd());
  const remote = getFlag("--remote", "");
  const branch = getFlag("--branch", process.env.UPSTREAM_BRANCH || "development");
  const skipNetworkFetch = args.includes("--no-fetch");
  const asJson = args.includes("--json");

  try {
    const info = fetchUpstreamBranch(repoDir, {
      remote,
      branch,
      skipNetworkFetch,
    });
    if (asJson) {
      console.log(JSON.stringify(info, null, 2));
    } else {
      console.log(
        `Fetched ${info.targetRef} (${info.remoteUrl || info.remote})` +
          (info.addedUpstreamRemote ? " [auto-added upstream from GitHub fork parent]" : "")
      );
      console.log(
        `Branch '${info.currentBranch}' is ${info.ahead} commit(s) ahead, ${info.behind} commit(s) behind ${info.targetRef}.`
      );
      if (info.incomingCommits.length > 0) {
        console.log("\nIncoming commits:");
        for (const c of info.incomingCommits) {
          console.log(`  • ${c}`);
        }
      }
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
