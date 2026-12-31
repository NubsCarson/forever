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

export function writeJsonFileAtomic(
  filePath: string | null,
  data: unknown,
  options?: { mode?: number },
): void {
  if (!filePath) return;
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const serialized = JSON.stringify(data, null, 2);
    if (options?.mode !== undefined) {
      fs.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: options.mode });
      fs.chmodSync(tmpPath, options.mode);
    } else {
      fs.writeFileSync(tmpPath, serialized, "utf8");
    }
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore cleanup failure in read-only environments
    }
    // Ignore disk write failure in read-only environments
  }
}
