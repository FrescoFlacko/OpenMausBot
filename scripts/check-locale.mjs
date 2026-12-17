// Validates the app's only catalog, src/locales/en.json: a JSON object of non-empty strings, each `{placeholder}`
// a word, and no other catalog beside it.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const LOCALES_DIR = join(dirname(SCRIPT_PATH), "..", "src", "locales");
const SOURCE_FILE = "en.json";
const BRACES = /[{}]/g;
const PLACEHOLDER = /\{\w+\}/g;

export function validateCatalog(catalog) {
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) return ["en.json must be a JSON object"];
  const problems = [];
  for (const [key, value] of Object.entries(catalog)) {
    if (!key.trim()) problems.push("en.json contains an empty key");
    if (typeof value !== "string" || !value.trim()) {
      problems.push(`${key || "(empty key)"}: value must be a non-empty string`);
      continue;
    }
    const stray = value.replace(PLACEHOLDER, "").match(BRACES);
    if (stray) problems.push(`${key}: a brace outside a {placeholder}`);
  }
  if (Object.keys(catalog).length === 0) problems.push("en.json must contain at least one string");
  return problems;
}

export function checkCatalog(directory = LOCALES_DIR) {
  const others = readdirSync(directory).filter((file) => file.endsWith(".json") && file !== SOURCE_FILE);
  const catalog = JSON.parse(readFileSync(join(directory, SOURCE_FILE), "utf8"));
  const problems = [
    ...others.map((file) => `${file}: the app ships English only; remove this catalog`),
    ...validateCatalog(catalog),
  ];
  if (problems.length > 0) throw new Error(problems.join("\n"));
  console.log(`en.json valid (${Object.keys(catalog).length} strings)`);
}

if (process.argv[1] && resolve(process.argv[1]) === SCRIPT_PATH) {
  try {
    checkCatalog();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
