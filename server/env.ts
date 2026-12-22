import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROJECT_ROOT = __dirname.endsWith(path.join("dist", "server"))
  ? path.resolve(__dirname, "..", "..")
  : path.resolve(__dirname, "..");

/**
 * Zero-dependency parser for .env / .env.local files.
 * Supports optional leading `export `, single/double quotes, escape sequences
 * inside double quotes, and inline `#` comments on unquoted values.
 */
export function parseEnvContent(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const line = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trim()
      : trimmed;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;

    const key = line.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = line.slice(eqIdx + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value
        .slice(1, -1)
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\r")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\");
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.search(/\s+#/);
      if (commentIdx >= 0) {
        value = value.slice(0, commentIdx).trim();
      }
    }

    result[key] = value;
  }

  return result;
}

/**
 * Loads `.env` and `.env.local` from projectRoot into targetEnv (defaults to process.env).
 * Precedence: pre-existing environment variables > `.env.local` > `.env`.
 */
export function loadEnvFiles(
  projectRoot = DEFAULT_PROJECT_ROOT,
  targetEnv: Record<string, string | undefined> = process.env,
): { loadedFiles: string[] } {
  const preExistingKeys = new Set<string>(
    Object.keys(targetEnv).filter((k) => targetEnv[k] !== undefined),
  );
  const loadedFiles: string[] = [];

  for (const filename of [".env", ".env.local"]) {
    const filePath = path.join(projectRoot, filename);
    if (!fs.existsSync(filePath)) continue;
    try {
      const content = fs.readFileSync(filePath, "utf8");
      const parsed = parseEnvContent(content);
      for (const [key, value] of Object.entries(parsed)) {
        if (!preExistingKeys.has(key)) {
          targetEnv[key] = value;
        }
      }
      loadedFiles.push(filePath);
    } catch {
      // Ignore unreadable optional env files
    }
  }

  return { loadedFiles };
}
