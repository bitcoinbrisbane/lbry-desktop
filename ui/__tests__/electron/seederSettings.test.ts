// TEMPORARY: goes with electron/seeder, see bitcoinbrisbane/lbry-desktop#814.
import fs from "fs";
import os from "os";
import path from "path";
import { SeederController } from "../../../electron/seeder/controller";
import { registerSeederIpc } from "../../../electron/seeder/ipc";
import { BLOB_PORT, DHT_PORT, SeederProcess, ChildLike } from "../../../electron/seeder/process";
import {
  DEFAULT_SETTINGS,
  MIN_MAX_BYTES,
  loadSettings,
  sanitizeSettings,
  saveSettings,
  validateSettings,
} from "../../../electron/seeder/settings";

const GIB = 1024 * 1024 * 1024;

describe("seeder settings", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "seeder-settings-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("is off by default, so nothing is opened until the person says so", () => {
    expect(DEFAULT_SETTINGS.enabled).toBe(false);
    expect(loadSettings(path.join(dir, "missing.json"))).toEqual(DEFAULT_SETTINGS);
  });

  it("saves and loads, privately", () => {
    const file = path.join(dir, "seeder", "settings.json");
    saveSettings(file, { enabled: true, maxBytes: 2 * GIB });
    expect(loadSettings(file)).toEqual({ enabled: true, maxBytes: 2 * GIB });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(file))).toEqual(["settings.json"]);
  });

  it("falls back to the defaults for a damaged file or bad values", () => {
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, "{not json");
    expect(loadSettings(file)).toEqual(DEFAULT_SETTINGS);
    fs.writeFileSync(file, JSON.stringify({ enabled: "yes", maxBytes: -5 }));
    expect(loadSettings(file)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it("rejects limits outside 100 MiB to 10 TiB and values of the wrong type", () => {
    expect(validateSettings({ enabled: true, maxBytes: GIB })).toBeNull();
    expect(validateSettings({ maxBytes: MIN_MAX_BYTES - 1 })).toMatch(/between/);
    expect(validateSettings({ maxBytes: 1e15 })).toMatch(/between/);
    expect(validateSettings({ maxBytes: "5" })).toMatch(/between/);
    expect(validateSettings({ maxBytes: 1.5 * GIB + 0.5 })).toMatch(/between/);
    expect(validateSettings({ enabled: 1 })).toMatch(/true or false/);
  });
});

class FakeChild implements ChildLike {
  pid = 1;
  stdout = null;
  stderr = null;
  private handlers: Record<string, Array<(...args: any[]) => void>> = {};
  on(event: "exit" | "error", listener: (...args: any[]) => void) {
    (this.handlers[event] = this.handlers[event] || []).push(listener);
  }
  killed = false;
  kill() {
    this.killed = true;
    (this.handlers.exit || []).forEach((h) => h(null));
  }
}

describe("SeederController", () => {
  let dir: string;
  let binary: string;
  let started: Array<{ args: string[] }>;
  let children: FakeChild[];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "seeder-controller-"));
    binary = path.join(dir, "seeder");
    fs.writeFileSync(binary, "");
    started = [];
    children = [];
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const make = () =>
    new SeederController(
      path.join(dir, "settings.json"),
      (settings) => {
        const seeder = new SeederProcess({
          binary,
          blobDirectory: path.join(dir, "blobs"),
          maxBytes: settings.maxBytes,
          serve: settings.enabled,
          stopTimeoutMs: 10,
          log: () => undefined,
          spawn: (_command, args) => {
            const child = new FakeChild();
            children.push(child);
            started.push({ args });
            return child;
          },
        });
        // Nothing answers the stop call, so stopping falls back to the kill, which the fake child honours.
        (seeder.client as any).call = async () => undefined;
        return seeder;
      },
      () => undefined
    );

  it("starts with storage only: no ports are opened until the person turns seeding on", async () => {
    const controller = make();
    await controller.start();
    expect(controller.running).toBe(true);
    expect(started[0].args).not.toContain("--blob-listen");
    expect(started[0].args).not.toContain("--dht-listen");
  });

  it("restarts with the blob and DHT ports when turned on, and with the new limit", async () => {
    const controller = make();
    await controller.start();
    await controller.update({ enabled: true, maxBytes: 2 * GIB });
    expect(started).toHaveLength(2);
    const args = started[1].args;
    expect(args[args.indexOf("--blob-listen") + 1]).toBe(`0.0.0.0:${BLOB_PORT}`);
    expect(args[args.indexOf("--dht-listen") + 1]).toBe(`0.0.0.0:${DHT_PORT}`);
    expect(args[args.indexOf("--max-bytes") + 1]).toBe(String(2 * GIB));
    expect(controller.running).toBe(true);
    expect(loadSettings(path.join(dir, "settings.json"))).toEqual({ enabled: true, maxBytes: 2 * GIB });
  });

  it("does not restart when nothing changed", async () => {
    const controller = make();
    await controller.start();
    await controller.update({ enabled: false });
    expect(started).toHaveLength(1);
  });

  it("refuses a bad limit and keeps what it had", async () => {
    const controller = make();
    await controller.start();
    await expect(controller.update({ maxBytes: 5 })).rejects.toThrow(/between/);
    expect(controller.settings).toEqual(DEFAULT_SETTINGS);
    expect(started).toHaveLength(1);
  });

  it("never runs two seeders at once when changes come quickly", async () => {
    const controller = make();
    await controller.start();
    await Promise.all([
      controller.update({ enabled: true }),
      controller.update({ maxBytes: GIB }),
      controller.update({ enabled: false }),
    ]);
    // Every one but the last was stopped before the next started, so only one is ever alive.
    expect(children.filter((child) => !child.killed)).toHaveLength(1);
    expect(children[children.length - 1].killed).toBe(false);
    expect(started).toHaveLength(4);
    expect(controller.settings).toEqual({ enabled: false, maxBytes: GIB });
    expect(controller.running).toBe(true);
  });

  it("keeps the settings when there is no binary, and reports it is not running", async () => {
    fs.rmSync(binary);
    const controller = make();
    await controller.start();
    expect(controller.running).toBe(false);
    expect(controller.client).toBeNull();
    await controller.update({ enabled: true });
    expect(controller.settings.enabled).toBe(true);
  });
});

describe("seeder settings IPC", () => {
  const setup = (update: (patch: unknown) => Promise<any>) => {
    const handlers: Record<string, (event: unknown, ...args: any[]) => unknown> = {};
    const settings = { settings: { enabled: false, maxBytes: GIB }, running: true, update };
    registerSeederIpc({ handle: (channel, listener) => (handlers[channel] = listener) }, () => null, settings);
    return handlers;
  };

  it("reports the settings and whether the seeder is running", async () => {
    const handlers = setup(async () => ({}));
    expect(await handlers["seeder:getSettings"]({})).toEqual({
      ok: true,
      result: { enabled: false, maxBytes: GIB, running: true },
    });
  });

  it("passes on only enabled and maxBytes", async () => {
    const update = jest.fn(async (patch: any) => ({ enabled: true, maxBytes: GIB, ...patch }));
    const handlers = setup(update);
    await handlers["seeder:setSettings"]({}, { enabled: true, listen: "0.0.0.0:1", binary: "/bin/sh" });
    expect(update).toHaveBeenCalledWith({ enabled: true });
  });

  it("answers an error instead of throwing", async () => {
    const handlers = setup(async () => {
      throw new Error("The disk limit must be between 100 MiB and 10 TiB");
    });
    expect(await handlers["seeder:setSettings"]({}, { maxBytes: 1 })).toEqual({
      ok: false,
      error: { name: "Error", message: "The disk limit must be between 100 MiB and 10 TiB" },
    });
  });
});
