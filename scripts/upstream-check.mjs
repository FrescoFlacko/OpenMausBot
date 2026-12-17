import { execFileSync } from "node:child_process";

const args = new Set(process.argv.slice(2));
const noFetch = args.has("--no-fetch");
const showStat = args.has("--stat");
const remote = process.env.OMB_UPSTREAM_REMOTE || "upstream";
const branch = process.env.OMB_UPSTREAM_BRANCH || "main";
const baseTag = process.env.OMB_UPSTREAM_TAG || "upstream-synced";

const WATCHED_PATHS = [
  "server/drivers/acp/copilot.ts",
  "server/drivers/acp/core.ts",
  "server/drivers/acp/custom-model-catalog.ts",
  "server/drivers/acp/session-system.ts",
  "server/drivers/acp/turn-state.ts",
  "server/drivers/acp/background-text.ts",
  "server/routines.ts",
  "server/routine-execution.ts",
  "server/routine-due.ts",
  "server/routine-cron-text.ts",
  "server/active-routines-context.ts",
  "src/components/ChatView.tsx",
  "src/components/GroupView.tsx",
  "src/components/CopilotModelPicker.tsx",
  "src/components/routines",
  "src/components/automations",
];

function git(gitArgs, { stdio = "pipe" } = {}) {
  return execFileSync("git", gitArgs, { encoding: "utf8", stdio });
}

function hasRef(ref) {
  try {
    git(["rev-parse", "--verify", "--quiet", ref]);
    return true;
  } catch {
    return false;
  }
}

if (!noFetch) {
  console.log(`Fetching ${remote}/${branch}...`);
  git(["fetch", remote, branch], { stdio: "inherit" });
}

const upstreamRef = `${remote}/${branch}`;
if (!hasRef(upstreamRef)) {
  console.error(`Missing ref ${upstreamRef}. Add the upstream remote or run without --no-fetch.`);
  process.exit(1);
}

const baseRef = hasRef(baseTag) ? baseTag : "main";
if (!hasRef(baseRef)) {
  console.error(`Missing base ref (${baseTag} or main). Create it with: git tag ${baseTag} <sha>`);
  process.exit(1);
}

const range = `${baseRef}..${upstreamRef}`;
const totalAll = git(["rev-list", "--count", range]).trim();
const logArgs = ["log", range, "--oneline", "--no-merges", ...(showStat ? ["--stat"] : []), "--", ...WATCHED_PATHS];
const filtered = git(logArgs).trim();

console.log(`\nUpstream range: ${range} (${totalAll} total commits on ${upstreamRef})`);
if (!filtered) {
  console.log("No upstream commits touch watched Copilot / Routines / core chat files.");
  process.exit(0);
}

const lines = filtered.split("\n");
console.log(`Matching commits touching watched core files (${showStat ? "with stats" : lines.length}):\n`);
console.log(filtered);
console.log("\nNext steps:");
console.log("  git show <sha> -- <file>     # inspect a specific commit");
console.log("  git cherry-pick -x <sha>     # apply a clean commit");
console.log(`  git tag -f ${baseTag} ${upstreamRef} && git push -f origin ${baseTag}  # advance sync marker after review`);
console.log("  pnpm check:lean              # confirm zero bloat re-entered");
