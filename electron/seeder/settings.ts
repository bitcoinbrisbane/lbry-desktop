// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
import fs from "fs";
import path from "path";
import { DEFAULT_MAX_BYTES } from "./process";

export const MIN_MAX_BYTES = 100 * 1024 * 1024;
export const MAX_MAX_BYTES = 10 * 1024 * 1024 * 1024 * 1024;

export type SeederSettings = {
  // Off until the person turns it on: serving opens a port and announces this machine to the whole network.
  enabled: boolean;
  maxBytes: number;
  // Do not run the seeder at all: no program, nothing stored, and the app hides its pages and buttons.
  disabled: boolean;
  // Which program seeds: the app's own, or LBRY Oxide, which the app downloads (see oxideRelease.ts).
  engine: SeederEngineName;
};

export type SeederEngineName = "builtin" | "oxide";
const ENGINES: SeederEngineName[] = ["builtin", "oxide"];

export const DEFAULT_SETTINGS: SeederSettings = {
  enabled: false,
  maxBytes: DEFAULT_MAX_BYTES,
  disabled: false,
  engine: "builtin",
};

// LBRY_NO_SEEDER=1 turns the seeder off completely whatever the setting says, for packagers, CI and anyone who wants
// the app as it was before the seeder. The setting cannot turn it back on.
export function seederForcedOff(env: Record<string, string | undefined>): boolean {
  return ["1", "true", "yes", "on"].includes((env.LBRY_NO_SEEDER || "").trim().toLowerCase());
}

// Anything the renderer or the file hands over is checked here, so a bad value never reaches the seeder's flags.
export function sanitizeSettings(input: unknown, fallback: SeederSettings = DEFAULT_SETTINGS): SeederSettings {
  const value = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const enabled = typeof value.enabled === "boolean" ? value.enabled : fallback.enabled;
  const disabled = typeof value.disabled === "boolean" ? value.disabled : fallback.disabled;
  const raw = value.maxBytes;
  const maxBytes =
    typeof raw === "number" && Number.isSafeInteger(raw) && raw >= MIN_MAX_BYTES && raw <= MAX_MAX_BYTES
      ? raw
      : fallback.maxBytes;
  const engine = ENGINES.includes(value.engine as SeederEngineName)
    ? (value.engine as SeederEngineName)
    : fallback.engine;
  return { enabled, maxBytes, disabled, engine };
}

// Like sanitizeSettings, but says what was wrong, for a value the person typed.
export function validateSettings(input: unknown): string | null {
  const value = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if ("enabled" in value && typeof value.enabled !== "boolean") return "enabled must be true or false";
  if ("disabled" in value && typeof value.disabled !== "boolean") return "disabled must be true or false";
  if ("engine" in value && !ENGINES.includes(value.engine as SeederEngineName))
    return "The seeding program must be builtin or oxide";
  if ("maxBytes" in value) {
    const raw = value.maxBytes;
    if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < MIN_MAX_BYTES || raw > MAX_MAX_BYTES) {
      return "The disk limit must be between 100 MiB and 10 TiB";
    }
  }
  return null;
}

export function loadSettings(file: string): SeederSettings {
  try {
    return sanitizeSettings(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(file: string, settings: SeederSettings) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(settings), { mode: 0o600 });
  fs.renameSync(temporary, file);
}
