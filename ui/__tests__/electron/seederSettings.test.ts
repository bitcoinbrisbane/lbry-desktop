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
  seederForcedOff,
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
    saveSettings(file, { enabled: true, maxBytes: 2 * GIB, disabled: false, engine: "builtin" });
    expect(loadSettings(file)).toEqual({ enabled: true, maxBytes: 2 * GIB, disabled: false, engine: "builtin" });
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
    expect(validateSettings({ disabled: "yes" })).toMatch(/true or false/);
    expect(validateSettings({ disabled: true })).toBeNull();
  });

  it("is on by default, and a file from before the setting existed is too", () => {
    expect(DEFAULT_SETTINGS.disabled).toBe(false);
    const file = path.join(dir, "old.json");
    fs.writeFileSync(file, JSON.stringify({ enabled: true, maxBytes: GIB }));
    expect(loadSettings(file)).toEqual({ enabled: true, maxBytes: GIB, disabled: false, engine: "builtin" });
  });

  it("reads LBRY_NO_SEEDER", () => {
    for (const on of ["1", "true", "TRUE", "yes", "on", " 1 "])
      expect(seederForcedOff({ LBRY_NO_SEEDER: on })).toBe(true);
    for (const off of [undefined, "", "0", "false", "no", "off", "maybe"]) {
      expect(seederForcedOff({ LBRY_NO_SEEDER: off })).toBe(false);
    }
    expect(seederForcedOff({})).toBe(false);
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

  const make = (forcedOff = false) =>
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
      () => undefined,
      forcedOff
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
    expect(loadSettings(path.join(dir, "settings.json"))).toEqual({
      enabled: true,
      maxBytes: 2 * GIB,
      disabled: false,
      engine: "builtin",
    });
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
    expect(controller.settings).toEqual({ enabled: false, maxBytes: GIB, disabled: false, engine: "builtin" });
    expect(controller.running).toBe(true);
  });

  it("does not start at all when it is turned off in the settings", async () => {
    saveSettings(path.join(dir, "settings.json"), { enabled: true, maxBytes: GIB, disabled: true, engine: "builtin" });
    const controller = make();
    await controller.start();
    expect(started).toHaveLength(0);
    expect(controller.running).toBe(false);
    expect(controller.disabled).toBe(true);
    expect(controller.client).toBeNull();
  });

  it("stops the seeder at once when it is turned off, and starts it again when turned back on", async () => {
    const controller = make();
    await controller.start();
    expect(controller.running).toBe(true);

    await controller.update({ disabled: true });
    expect(controller.running).toBe(false);
    expect(children[0].killed).toBe(true);
    expect(loadSettings(path.join(dir, "settings.json")).disabled).toBe(true);

    await controller.update({ disabled: false });
    expect(controller.running).toBe(true);
    expect(started).toHaveLength(2);
  });

  it("keeps the other settings while it is off, so turning it on restores them", async () => {
    const controller = make();
    await controller.start();
    await controller.update({ enabled: true, maxBytes: 2 * GIB });
    await controller.update({ disabled: true });
    await controller.update({ disabled: false });
    const args = started[started.length - 1].args;
    expect(args).toContain("--blob-listen");
    expect(args[args.indexOf("--max-bytes") + 1]).toBe(String(2 * GIB));
  });

  it("never starts with LBRY_NO_SEEDER, and the setting cannot turn it on", async () => {
    const controller = make(true);
    await controller.start();
    expect(started).toHaveLength(0);
    expect(controller.forcedOff).toBe(true);
    expect(controller.disabled).toBe(true);

    await controller.update({ disabled: false, enabled: true });
    expect(started).toHaveLength(0);
    expect(controller.running).toBe(false);
    // What the person chose is still saved: it applies when the app is started without the variable.
    expect(controller.settings.enabled).toBe(true);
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
    const settings = {
      settings: { enabled: false, maxBytes: GIB, disabled: false, engine: "builtin" as const },
      running: true,
      forcedOff: false,
      update,
    };
    registerSeederIpc({ handle: (channel, listener) => (handlers[channel] = listener) }, () => null, settings);
    return handlers;
  };

  it("reports the settings and whether the seeder is running", async () => {
    const handlers = setup(async () => ({}));
    expect(await handlers["seeder:getSettings"]({})).toEqual({
      ok: true,
      result: {
        enabled: false,
        maxBytes: GIB,
        disabled: false,
        engine: "builtin",
        running: true,
        forcedOff: false,
        note: null,
      },
    });
  });

  it("passes on only enabled, maxBytes, disabled and engine", async () => {
    const update = jest.fn(async (patch: any) => ({ enabled: true, maxBytes: GIB, disabled: false, ...patch }));
    const handlers = setup(update);
    await handlers["seeder:setSettings"]({}, { enabled: true, listen: "0.0.0.0:1", binary: "/bin/sh" });
    expect(update).toHaveBeenLastCalledWith({ enabled: true });
    await handlers["seeder:setSettings"]({}, { disabled: true, forcedOff: false });
    expect(update).toHaveBeenLastCalledWith({ disabled: true });
    await handlers["seeder:setSettings"]({}, { engine: "oxide", program: "/bin/sh" });
    expect(update).toHaveBeenLastCalledWith({ engine: "oxide" });
  });

  it("says when the seeder is turned off by the environment", async () => {
    const settings = {
      settings: { enabled: false, maxBytes: GIB, disabled: false },
      running: false,
      forcedOff: true,
      update: async () => ({}),
    } as any;
    const handlers: Record<string, any> = {};
    registerSeederIpc({ handle: (channel, listener) => (handlers[channel] = listener) }, () => null, settings);
    expect((await handlers["seeder:getSettings"]({})).result).toMatchObject({ running: false, forcedOff: true });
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
