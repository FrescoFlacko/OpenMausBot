import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

const BANNED_PATHS = [
  "cloudflare",
  "apps",
  "relay",
  "connector",
  "enterprise",
  "deploy",
  "evals",
  "announcements",
  "companion",
  "native",
  "electron-builder.yml",
  "server/announcements",
  "server/browser",
  "server/cloud-browser",
  "server/data",
  "server/daily-checkin.ts",
  "server/email",
  "server/github",
  "server/icloud-calendar",
  "server/local-apps",
  "server/meetings",
  "server/model-catalog",
  "server/onepassword.ts",
  "server/pages",
  "server/phone-screen",
  "server/phones",
  "server/postiz",
  "server/sentinel",
  "server/tts",
  "server/vault",
  "server/drivers/claude.ts",
  "server/drivers/codex.ts",
  "server/drivers/grok-build",
  "server/drivers/muse-code.ts",
  "src/assets/adplug",
  "src/assets/bubblav",
  "src/assets/whop",
  "src/assets/whats-new",
  "src/components/announcements",
  "src/components/browser",
  "src/components/cloud-buy",
  "src/components/cloud-welcome",
  "src/components/data",
  "src/components/devices",
  "src/components/github",
  "src/components/keys/KeysPage.tsx",
  "src/components/published-apps",
  "src/components/whats-new",
  "src/components/widget",
  "third_party/cloudflared",
  "third_party/cua-driver",
  "third_party/onepassword-sdk",
];

const BANNED_PACKAGES = [
  "@1password/sdk",
  "@anthropic-ai/claude-agent-sdk",
  "@anthropic-ai/sdk",
  "@codemirror/lang-sql",
  "@cursor/sdk",
  "@duckdb/node-api",
  "@fishaudio/agent-client",
  "@hpke/core",
  "@modelcontextprotocol/ext-apps",
  "@muse-code/sdk",
  "@novnc/novnc",
  "@opentelemetry/api",
  "@opentelemetry/semantic-conventions",
  "@resvg/resvg-js",
  "@trycua/cua-driver",
  "ag-grid-community",
  "ag-grid-react",
  "electron-builder",
  "electron-updater",
  "imapflow",
  "mailparser",
  "mammoth",
  "nodemailer",
  "pdfjs-dist",
  "posthog-js",
  "qrcode-terminal",
  "qrcode.react",
  "vega",
  "vega-embed",
  "vega-interpreter",
  "vega-lite",
  "wrangler",
  "xlsx",
];

const violations = [];

// 1. Banned directories / files
for (const rel of BANNED_PATHS) {
  if (fs.existsSync(path.join(ROOT, rel))) {
    violations.push(`Banned path re-introduced: ${rel}`);
  }
}

// 2. Banned packages in package.json
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const allDeps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
for (const name of BANNED_PACKAGES) {
  if (name in allDeps) {
    violations.push(`Banned package in package.json: ${name}`);
  }
}

// 3. No installed @opentelemetry/* packages in node_modules or pnpm-lock.yaml snapshots
const otelDir = path.join(ROOT, "node_modules", "@opentelemetry");
if (fs.existsSync(otelDir) && fs.readdirSync(otelDir).length > 0) {
  violations.push(`Installed @opentelemetry packages found in node_modules/@opentelemetry`);
}
const lockfile = fs.readFileSync(path.join(ROOT, "pnpm-lock.yaml"), "utf8");
if (/^\s+'?@opentelemetry\/[^@\s]+@[\d.]+/m.test(lockfile)) {
  violations.push("Installed @opentelemetry/* package entry found in pnpm-lock.yaml");
}

// 4. Only CopilotAgentDriver registered in server/drivers/builtIn.ts
const builtInPath = path.join(ROOT, "server/drivers/builtIn.ts");
const builtInSrc = fs.readFileSync(builtInPath, "utf8");
const builtInMatch = builtInSrc.match(/BUILT_IN_DRIVERS[^=]*=\s*\[([\s\S]*?)\]/);
if (!builtInMatch) {
  violations.push("Could not parse BUILT_IN_DRIVERS in server/drivers/builtIn.ts");
} else {
  const entries = builtInMatch[1]
    .split(",")
    .map((s) => s.replace(/\/\/.*$/gm, "").trim())
    .filter(Boolean);
  if (entries.length !== 1 || entries[0] !== "CopilotAgentDriver") {
    violations.push(`BUILT_IN_DRIVERS must contain only [CopilotAgentDriver], found: [${entries.join(", ")}]`);
  }
}

// 5. Slim Electron shell check (keep electron/ minimal and decoupled)
const electronDir = path.join(ROOT, "electron");
if (fs.existsSync(electronDir)) {
  const electronFiles = fs.readdirSync(electronDir);
  if (electronFiles.length > 10) {
    violations.push(`electron/ grew unexpectedly (${electronFiles.length} entries; expected <= 10 for slim shell)`);
  }
}

// 6. Zero PostHog tokens in src/
const analyticsSrc = fs.readFileSync(path.join(ROOT, "src/lib/analytics.ts"), "utf8");
if (/posthog\.com|posthog-js|phc_/i.test(analyticsSrc)) {
  violations.push("PostHog reference found in src/lib/analytics.ts");
}

if (violations.length > 0) {
  console.error("Lean guardrail check FAILED:\n" + violations.map((v) => `  - ${v}`).join("\n"));
  process.exit(1);
}

console.log("Lean guardrails OK (Copilot-only, zero telemetry/OTel/native bloat).");
