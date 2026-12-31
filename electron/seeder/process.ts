// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { spawn as nodeSpawn } from "child_process";
import type { DaemonCredentials } from "../daemonAuth";
import { SeederClient } from "./client";

export const SEEDER_PORT = 5281;
// Where other nodes fetch blobs (TCP) and find them (UDP). Not 3333 and 4444, which the daemon uses.
export const BLOB_PORT = 3334;
export const DHT_PORT = 4445;
// A few GiB is a fair gift of disk, and never unlimited. The person can change it in the settings.
export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024 * 1024;

// The part of a child process this needs, so it can be tested without starting one.
export interface ChildLike {
  pid?: number;
  stdout?: { on(event: "data", listener: (data: Buffer) => void): unknown } | null;
  stderr?: { on(event: "data", listener: (data: Buffer) => void): unknown } | null;
  on(event: "exit" | "error", listener: (...args: any[]) => void): unknown;
  kill(signal?: string): unknown;
}
export type SpawnFunction = (
  command: string,
  args: string[],
  options: { env: Record<string, string | undefined>; cwd?: string }
) => ChildLike;

// The binary: LBRY_SEEDER, else next to the daemon in the app's static folder.
export function seederBinaryPath(
  env: Record<string, string | undefined>,
  platform: string,
  resourcesPath: string,
  staticPath: string
): string {
  if (env.LBRY_SEEDER) return env.LBRY_SEEDER;
  const name = platform === "win32" ? "seeder.exe" : "seeder";
  return env.NODE_ENV === "production"
    ? path.join(resourcesPath, "static/daemon", name)
    : path.join(staticPath, "daemon", name);
}

// Its own random credentials, not the daemon's: the seeder is a separate program and has no need of the daemon's.
export function newSeederCredentials(): DaemonCredentials {
  return { username: "seeder", password: crypto.randomBytes(24).toString("hex") };
}

export type SeederOptions = {
  binary: string;
  blobDirectory: string;
  maxBytes?: number;
  // Serve blobs to other nodes and announce them in the DHT. Off keeps the seeder to storing, with no open port.
  serve?: boolean;
  port?: number;
  stopTimeoutMs?: number;
  spawn?: SpawnFunction;
  log?: (message: string) => void;
};

export class SeederProcess {
  readonly credentials = newSeederCredentials();
  readonly client: SeederClient;
  private child: ChildLike | null = null;
  private exited: Promise<void> | null = null;
  private readonly port: number;

  constructor(private readonly options: SeederOptions) {
    this.port = options.port ?? SEEDER_PORT;
    this.client = new SeederClient(this.port, this.credentials);
  }

  get running(): boolean {
    return this.child !== null;
  }

  // Starts the seeder. Returns false, and leaves the app to carry on without one, when there is no binary or it
  // cannot start: the seeder is optional and must never stop the app.
  start(): boolean {
    const log = this.options.log ?? console.log;
    if (this.child) return true;
    if (!fs.existsSync(this.options.binary)) {
      log(`Seeder: no binary at ${this.options.binary}, running without one`);
      return false;
    }
    const spawn = this.options.spawn ?? (nodeSpawn as unknown as SpawnFunction);
    const args = [
      "--listen",
      `127.0.0.1:${this.port}`,
      "--blob-dir",
      this.options.blobDirectory,
      "--max-bytes",
      String(this.options.maxBytes ?? DEFAULT_MAX_BYTES),
      // The app holds its end of the pipe open, so if the app dies the seeder goes with it and frees the port.
      "--exit-with-parent",
    ];
    if (this.options.serve) args.push("--blob-listen", `0.0.0.0:${BLOB_PORT}`, "--dht-listen", `0.0.0.0:${DHT_PORT}`);
    const env = {
      ...process.env,
      ADMIN_USERNAME: this.credentials.username,
      ADMIN_PASSWORD: this.credentials.password,
    };

    let child: ChildLike;
    try {
      child = spawn(this.options.binary, args, { env });
    } catch (error) {
      log(`Seeder: cannot start: ${(error as Error).message}`);
      return false;
    }
    this.child = child;
    this.exited = new Promise<void>((resolve) => {
      child.on("exit", (code: number | null) => {
        log(`Seeder: exited (${code})`);
        if (this.child === child) this.child = null;
        resolve();
      });
      child.on("error", (error: Error) => {
        log(`Seeder: ${error.message}`);
        if (this.child === child) this.child = null;
        resolve();
      });
    });
    child.stdout?.on("data", (data) => log(`Seeder: ${String(data).trimEnd()}`));
    child.stderr?.on("data", (data) => log(`Seeder: ${String(data).trimEnd()}`));
    return true;
  }

  // Asks it to stop, and kills it when it has not exited in time. Resolves when it is gone.
  async stop(): Promise<void> {
    const child = this.child;
    const exited = this.exited;
    if (!child || !exited) return;
    try {
      await this.client.call("stop");
    } catch {
      // Not answering is what the kill below is for.
    }
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), this.options.stopTimeoutMs ?? 3000);
    });
    const killed = await Promise.race([exited.then(() => false), timedOut]);
    clearTimeout(timer);
    if (killed) {
      child.kill();
      await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 1000))]);
    }
  }
}
