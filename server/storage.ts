import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function sha256Hex(data: string | Buffer | Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function stripDashes(text: string): string {
  return text.replace(/[\u2013\u2014]/g, "-").trim();
}

export function readJsonFile<T>(filePath: string | null): T | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

export function writeJsonFileAtomic(filePath: string | null, data: unknown): void {
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Ignore disk write failure in read-only environments
  }
}
