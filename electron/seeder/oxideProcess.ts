// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814 and #876.
// Runs LBRY Oxide in place of the app's own seeder. Oxide is a whole node; here it is given a folder of its own, a
// random access key, and the seeder's blob folder, and is asked only to seed.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { spawn as nodeSpawn } from "child_process";
import { BLOB_PORT, DHT_PORT, DEFAULT_MAX_BYTES, ChildLike, SpawnFunction } from "./process";
import { OxideClient } from "./oxideClient";

// Not Oxide's usual ports (5580, 5566, 5581), so a copy the person runs by themselves is left alone.
export const OXIDE_UI_PORT = 5282;
export const OXIDE_REFLECTOR_PORT = 5283;
export const OXIDE_GUEST_PORT = 5284;

const GIB = 1024 * 1024 * 1024;

export type OxideOptions = {
  // Finds the program, downloading it when needed. Throws a message fit to show.
  program: () => Promise<string>;
  // Oxide's own folder: its settings, identity and lists.
  dataDirectory: string;
  // The seeder's blob folder. Both programs keep one file per blob named by its hash, so they share it.
  blobDirectory: string;
  maxBytes?: number;
  // Offer the blobs to other people. Off pauses the node: nothing announced, nothing taken from outside.
  serve?: boolean;
  port?: number;
  stopTimeoutMs?: number;
  spawn?: SpawnFunction;
  log?: (message: string) => void;
  // Told what is going on while it starts, for the settings page.
  note?: (message: string | null) => void;
};

// Sets the given keys in Oxide's settings file and keeps the rest. An empty value removes the key, which is how
// Oxide spells "the default".
export function writeOxideSettings(file: string, changes: Record<string, string>) {
  const values = new Map<string, string>();
  try {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const tab = line.indexOf("\t");
      if (tab > 0) values.set(line.slice(0, tab), line.slice(tab + 1).replace(/\r$/, ""));
    }
  } catch {
    // No file yet.
  }
  for (const [key, value] of Object.entries(changes)) {
    if (value === "") values.delete(key);
    else values.set(key, value);
  }
  const text = Array.from(values, ([key, value]) => `${key}\t${value}\n`).join("");
  fs.writeFileSync(file, text, { mode: 0o600 });
}

// Oxide takes the disk limit in whole GB, and ignores a file that lacks any of its fields.
export function writeOxideConfig(file: string, maxBytes: number) {
  let current: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object") current = parsed;
  } catch {
    // No file yet.
  }
  const config = {
    resource_level: "Light",
    operation_mode: "Simple",
    visible: true,
    reflector_gb: 0,
    ...current,
    storage_limit_gb: Math.max(1, Math.floor(maxBytes / GIB)),
  };
  fs.writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });
}

// Makes Oxide's "blobs" the seeder's blob folder. A folder Oxide already filled by itself is left as it is.
export function linkBlobFolder(dataDirectory: string, blobDirectory: string) {
  fs.mkdirSync(blobDirectory, { recursive: true });
  fs.mkdirSync(dataDirectory, { recursive: true });
  const link = path.join(dataDirectory, "blobs");
  try {
    fs.lstatSync(link);
    return;
  } catch {
    // Not there yet.
  }
  // A junction needs no special rights on Windows; elsewhere the type is ignored.
  fs.symlinkSync(blobDirectory, link, "junction");
}

export class OxideProcess {
  readonly client: OxideClient;
  private readonly token = crypto.randomBytes(24).toString("hex");
  private child: ChildLike | null = null;
  private exited: Promise<void> | null = null;
  private readonly port: number;

  constructor(private readonly options: OxideOptions) {
    this.port = options.port ?? OXIDE_UI_PORT;
    this.client = new OxideClient(this.port, this.token);
  }

  get running(): boolean {
    return this.child !== null;
  }

  // Starts Oxide. Returns false, and leaves the app to carry on without a seeder, when it cannot be downloaded or
  // started: seeding is optional and must never stop the app.
  async start(): Promise<boolean> {
    const log = this.options.log ?? console.log;
    const note = this.options.note ?? (() => undefined);
    if (this.child) return true;

    let program: string;
    try {
      note("Getting LBRY Oxide...");
      program = await this.options.program();
    } catch (error) {
      log(`Seeder: ${(error as Error).message}`);
      note((error as Error).message);
      return false;
    }

    const directory = this.options.dataDirectory;
    let child: ChildLike;
    try {
      linkBlobFolder(directory, this.options.blobDirectory);
      this.stopLeftover(program);
      writeOxideConfig(path.join(directory, "node_config.json"), this.options.maxBytes ?? DEFAULT_MAX_BYTES);
      writeOxideSettings(path.join(directory, "node_settings.tsv"), {
        offer_seed: this.options.serve ? "1" : "",
        // Other Oxide nodes fetch straight from this one, with no port open.
        seed_direct: this.options.serve ? "1" : "",
        node_on: this.options.serve ? "" : "0",
        // The app decides which version runs, so Oxide need not look for a newer one.
        update_hint: "0",
      });
      const spawn = this.options.spawn ?? (nodeSpawn as unknown as SpawnFunction);
      const args = [String(BLOB_PORT), "--data-dir", directory, "--ui-port", String(this.port)];
      const env = {
        ...process.env,
        // Without this key its local pages and API answer nothing.
        LBRY_API_TOKEN: this.token,
        LBRY_DHT_PORT: String(DHT_PORT),
        LBRY_REFLECTOR_PORT: String(OXIDE_REFLECTOR_PORT),
        LBRY_GUEST_PORT: String(OXIDE_GUEST_PORT),
      };
      child = spawn(program, args, { env, cwd: directory });
    } catch (error) {
      log(`Seeder: cannot start LBRY Oxide: ${(error as Error).message}`);
      note("LBRY Oxide could not be started.");
      return false;
    }
    this.child = child;
    note(null);
    try {
      if (child.pid) fs.writeFileSync(this.pidFile, String(child.pid));
    } catch {
      // Only used to tidy up after a crash.
    }
    this.exited = new Promise<void>((resolve) => {
      const gone = (message: string) => {
        log(`Seeder: LBRY Oxide ${message}`);
        if (this.child === child) {
          this.child = null;
          note("LBRY Oxide stopped by itself.");
        }
        resolve();
      };
      child.on("exit", (code: number | null) => gone(`exited (${code})`));
      child.on("error", (error: Error) => gone(error.message));
    });
    child.stdout?.on("data", (data) => log(`Oxide: ${String(data).trimEnd()}`));
    child.stderr?.on("data", (data) => log(`Oxide: ${String(data).trimEnd()}`));
    return true;
  }

  private get pidFile(): string {
    return path.join(this.options.dataDirectory, "app.pid");
  }

  // Oxide does not stop when the app that started it dies, and then holds the ports. On Linux a copy this app left
  // behind is recognised by its program file and stopped; elsewhere the new one fails to start and says so.
  private stopLeftover(program: string) {
    try {
      const pid = Number(fs.readFileSync(this.pidFile, "utf8").trim());
      if (!Number.isSafeInteger(pid) || pid <= 1) return;
      if (fs.readlinkSync(`/proc/${pid}/exe`) !== fs.realpathSync(program)) return;
      process.kill(pid);
    } catch {
      // No such file, no such process, or not Linux.
    }
  }

  // Oxide has no call to stop it: it is sent the ordinary signal, and killed when it has not gone in time.
  async stop(): Promise<void> {
    const child = this.child;
    const exited = this.exited;
    if (!child || !exited) return;
    this.child = null;
    child.kill();
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), this.options.stopTimeoutMs ?? 5000);
    });
    const late = await Promise.race([exited.then(() => false), timedOut]);
    clearTimeout(timer);
    if (late) {
      child.kill("SIGKILL");
      await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 1000))]);
    }
    try {
      fs.unlinkSync(this.pidFile);
    } catch {
      // Already gone.
    }
  }
}
