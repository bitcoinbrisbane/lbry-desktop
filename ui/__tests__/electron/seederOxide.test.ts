// TEMPORARY: goes with electron/seeder, see bitcoinbrisbane/lbry-desktop#814 and #876.
import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import zlib from "zlib";
import { SeederError } from "../../../electron/seeder/client";
import { SeederController } from "../../../electron/seeder/controller";
import { OxideClient, pinJobFromOxide } from "../../../electron/seeder/oxideClient";
import {
  OxideProcess,
  linkBlobFolder,
  writeOxideConfig,
  writeOxideSettings,
} from "../../../electron/seeder/oxideProcess";
import {
  OXIDE_ASSETS,
  OXIDE_VERSION,
  OxideUnavailableError,
  ensureOxide,
  oxideAssetFor,
  programFromTar,
} from "../../../electron/seeder/oxideRelease";
import { sanitizeSettings, validateSettings } from "../../../electron/seeder/settings";
import type { ChildLike } from "../../../electron/seeder/process";

const GIB = 1024 * 1024 * 1024;
const SD = "4f".repeat(48);

// One entry of a .tar file.
function tarEntry(name: string, body: Buffer, type = "0"): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write(body.length.toString(8).padStart(11, "0"), 124);
  header.write(type, 156);
  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512);
  body.copy(padded);
  return Buffer.concat([header, padded]);
}
const tarOf = (...entries: Buffer[]) => Buffer.concat([...entries, Buffer.alloc(1024)]);

describe("the LBRY Oxide release", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "oxide-release-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("names a download with a checksum for Linux and Windows, and none for macOS", () => {
    for (const key of ["linux-x64", "linux-arm64", "win32-x64"]) {
      expect(OXIDE_ASSETS[key].sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(OXIDE_ASSETS[key].size).toBeGreaterThan(1_000_000);
    }
    expect(oxideAssetFor("darwin", "arm64")).toBeNull();
  });

  it("takes only the program out of the archive, from one folder down", () => {
    const program = Buffer.from("the program");
    const tar = tarOf(
      tarEntry("lbry-oxide-1/", Buffer.alloc(0), "5"),
      tarEntry("lbry-oxide-1/README.md", Buffer.from("x".repeat(700))),
      tarEntry("lbry-oxide-1/docs/lbry-oxide", Buffer.from("not this one")),
      tarEntry("lbry-oxide-1/lbry-oxide", program)
    );
    expect(programFromTar(tar, "lbry-oxide")).toEqual(program);
    expect(programFromTar(tarOf(tarEntry("../lbry-oxide", program)), "lbry-oxide")).toEqual(program);
    expect(programFromTar(tarOf(tarEntry("lbry-oxide", program)), "lbry-oxide")).toBeNull();
    expect(programFromTar(tarOf(tarEntry("a/README.md", program)), "lbry-oxide")).toBeNull();
  });

  describe("downloading", () => {
    const real = { ...OXIDE_ASSETS["linux-x64"] };
    const archive = zlib.gzipSync(tarOf(tarEntry("lbry-oxide-1/lbry-oxide", Buffer.from("#!/bin/true\n"))));
    const reply =
      (body: Buffer, status = 200) =>
      async () => ({
        ok: status === 200,
        status,
        arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) as ArrayBuffer,
      });
    const options = (fetch: any) => ({ directory: dir, platform: "linux", arch: "x64", fetch, log: () => undefined });

    beforeEach(() => {
      OXIDE_ASSETS["linux-x64"] = {
        ...real,
        size: archive.length,
        sha256: crypto.createHash("sha256").update(archive).digest("hex"),
      };
    });
    afterEach(() => {
      OXIDE_ASSETS["linux-x64"] = real;
    });

    it("downloads the pinned release once, and writes a program that can be run", async () => {
      const fetch = jest.fn(reply(archive) as (url: string) => Promise<any>);
      const program = await ensureOxide(options(fetch));
      expect(program).toBe(path.join(dir, OXIDE_VERSION, "lbry-oxide"));
      expect(fetch.mock.calls[0][0]).toBe(
        `https://github.com/donpacko-source/lbry-oxide/releases/download/v${OXIDE_VERSION}/lbry-oxide-linux-x86_64.tar.gz`
      );
      expect(fs.readFileSync(program, "utf8")).toBe("#!/bin/true\n");
      if (process.platform !== "win32") expect(fs.statSync(program).mode & 0o111).not.toBe(0);

      expect(await ensureOxide(options(fetch))).toBe(program);
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("refuses a download that does not match the checksum, and writes nothing", async () => {
      const other = zlib.gzipSync(tarOf(tarEntry("lbry-oxide-1/lbry-oxide", Buffer.from("something else"))));
      const error = await ensureOxide(options(reply(other))).catch((e) => e);
      expect(error).toBeInstanceOf(OxideUnavailableError);
      expect(error.message).toMatch(/checksum/);
      expect(fs.readdirSync(dir)).toEqual([]);
    });

    it("says so when the download fails or there is none for this computer", async () => {
      expect((await ensureOxide(options(reply(archive, 404))).catch((e) => e)).message).toMatch(/404/);
      const offline = async () => {
        throw new Error("no network");
      };
      expect((await ensureOxide(options(offline)).catch((e) => e)).message).toMatch(/no network/);
      const mac = await ensureOxide({ ...options(reply(archive)), platform: "darwin", arch: "arm64" }).catch((e) => e);
      expect(mac.message).toMatch(/no download for this kind of computer/);
    });
  });
});

// A stand-in for Oxide's local API.
function startOxide(routes: Record<string, unknown>) {
  const requests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders }> = [];
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method || "", url: request.url || "", headers: request.headers });
    if (request.headers.authorization !== "Bearer key") {
      response.writeHead(401);
      return response.end("no");
    }
    const body = routes[`${request.method} ${request.url}`];
    response.writeHead(body === undefined ? 404 : 200, { "Content-Type": "application/json" });
    response.end(body === undefined ? "nicht gefunden" : JSON.stringify(body));
  });
  return new Promise<{ port: number; requests: typeof requests; close: () => Promise<void> }>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: (server.address() as { port: number }).port,
        requests,
        close: () => new Promise<void>((done) => server.close(() => done())),
      })
    )
  );
}

const OXIDE_STATUS = {
  dht_running: true,
  dht_contacts: 39,
  tcp_port: 3334,
  way: { role: "seed", giving: "bridge", reach: "no" },
  blobs: 5,
  used_bytes: 7864354,
  limit_bytes: 10 * GIB,
  traffic: { blobs: 2, bytes: 4000000, peer_list: [] },
  announce: { ok_total: 3 },
  jobs: [{ hash: SD, state: "fertig", running: false, have: 4, total: 4, ago: 5 }],
};
const OXIDE_STREAMS = [
  { sd: SD, title: "a.mp4", size: 7863152, have: 4, total: 4, complete: true, offer: true },
  { sd: "aa".repeat(48), title: "b.mp4", size: 100, have: 1, total: 9, complete: false, offer: true },
];

describe("OxideClient", () => {
  it("answers the seeder's status from Oxide's, with how it is sharing", async () => {
    const server = await startOxide({ "GET /api/status": OXIDE_STATUS, "GET /api/streams": OXIDE_STREAMS });
    const status: any = await new OxideClient(server.port, "key").call("status");
    await server.close();
    expect(status).toMatchObject({
      blobs: 5,
      size_bytes: 7864354,
      limit_bytes: 10 * GIB,
      pinned: 1,
      pinned_bytes: 7863152,
      serving: { listening: true, port: 3334, served: 2 },
      dht: { listening: true, connected: true, nodes: 39, announced: 3 },
      oxide: { role: "seed", giving: "bridge", reach: "no", served_bytes: 4000000 },
    });
    expect(server.requests[0].headers.authorization).toBe("Bearer key");
  });

  it("lists the complete streams as kept, and the downloads as jobs", async () => {
    const server = await startOxide({ "GET /api/status": OXIDE_STATUS, "GET /api/streams": OXIDE_STREAMS });
    const client = new OxideClient(server.port, "key");
    expect(await client.call("blob_pinned")).toEqual([{ sd_hash: SD, blobs: 4, bytes: 7863152 }]);
    expect(await client.call("blob_pin_list")).toEqual([
      { sd_hash: SD, state: "done", total: 4, have: 4, failed: 0, bytes: 0 },
    ]);
    await server.close();
  });

  it("keeps a stream by asking Oxide to fetch it, and stops by asking it to delete it", async () => {
    const server = await startOxide({
      "GET /api/status": OXIDE_STATUS,
      [`POST /api/get/${SD}`]: { ok: true },
      [`POST /api/streams/del/${SD}`]: { ok: true },
    });
    const client = new OxideClient(server.port, "key");
    expect(await client.call("blob_pin", { sd_hash: SD })).toMatchObject({ sd_hash: SD, state: "done" });
    expect(await client.call("blob_unpin", { sd_hash: SD.toUpperCase() })).toBe(SD);
    await server.close();
    const posts = server.requests.filter((request) => request.method === "POST");
    expect(posts.map((request) => request.url)).toEqual([`/api/get/${SD}`, `/api/streams/del/${SD}`]);
    // Oxide takes a change only from its own pages.
    expect(posts[0].headers.origin).toBe(`http://127.0.0.1:${server.port}`);
  });

  it("never puts anything but a stream hash into the address", async () => {
    const server = await startOxide({});
    const client = new OxideClient(server.port, "key");
    for (const bad of ["", "../wallet/reveal", SD + "/x", "zz".repeat(48)]) {
      await expect(client.call("blob_pin", { sd_hash: bad })).rejects.toThrow(/not a stream hash/);
      await expect(client.call("blob_unpin", { sd_hash: bad })).rejects.toThrow(/not a stream hash/);
    }
    await server.close();
    expect(server.requests).toEqual([]);
  });

  it("refuses the methods Oxide has no equal for, and says when the key is wrong", async () => {
    const server = await startOxide({ "GET /api/status": OXIDE_STATUS });
    await expect(new OxideClient(server.port, "key").call("blob_clean")).rejects.toThrow(SeederError);
    await expect(new OxideClient(server.port, "wrong").call("blob_pin_list")).rejects.toThrow(/access key/);
    await server.close();
  });

  it("reads a download's state", () => {
    expect(pinJobFromOxide({ hash: SD, state: "läuft", running: true, have: 1, total: 4 }).state).toBe("running");
    expect(pinJobFromOxide({ hash: SD, state: "angehalten", have: 1, total: 4 }).state).toBe("running");
    expect(pinJobFromOxide({ hash: SD, state: "fehlgeschlagen", have: 1, total: 4 })).toMatchObject({
      state: "failed",
      error: "fehlgeschlagen",
    });
  });
});

class FakeChild implements ChildLike {
  pid = 1;
  stdout = null;
  stderr = null;
  signals: Array<string | undefined> = [];
  private handlers: Record<string, Array<(...args: any[]) => void>> = {};
  on(event: "exit" | "error", listener: (...args: any[]) => void) {
    (this.handlers[event] = this.handlers[event] || []).push(listener);
  }
  kill(signal?: string) {
    this.signals.push(signal);
    this.exit();
  }
  exit() {
    (this.handlers.exit || []).forEach((h) => h(null));
  }
}

describe("OxideProcess", () => {
  let dir: string;
  let spawned: Array<{ command: string; args: string[]; options: any; child: FakeChild }>;
  let notes: Array<string | null>;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "oxide-process-"));
    spawned = [];
    notes = [];
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const make = (extra: any = {}) =>
    new OxideProcess({
      program: async () => "/opt/lbry-oxide",
      dataDirectory: path.join(dir, "oxide"),
      blobDirectory: path.join(dir, "blobfiles"),
      maxBytes: 3 * GIB,
      serve: true,
      log: () => undefined,
      note: (message) => notes.push(message),
      spawn: (command, args, options) => {
        const child = new FakeChild();
        spawned.push({ command, args, options, child });
        return child;
      },
      ...extra,
    });
  const settingsFile = () => fs.readFileSync(path.join(dir, "oxide", "node_settings.tsv"), "utf8");

  it("starts Oxide on the seeder's ports, with a key of its own and the seeder's blob folder", async () => {
    const oxide = make();
    expect(await oxide.start()).toBe(true);
    expect(oxide.running).toBe(true);

    const { command, args, options } = spawned[0];
    expect(command).toBe("/opt/lbry-oxide");
    expect(args).toEqual(["3334", "--data-dir", path.join(dir, "oxide"), "--ui-port", "5282"]);
    expect(options.cwd).toBe(path.join(dir, "oxide"));
    expect(options.env.LBRY_API_TOKEN).toMatch(/^[0-9a-f]{48}$/);
    expect(options.env).toMatchObject({ LBRY_DHT_PORT: "4445", LBRY_REFLECTOR_PORT: "5283", LBRY_GUEST_PORT: "5284" });

    expect(fs.realpathSync(path.join(dir, "oxide", "blobs"))).toBe(fs.realpathSync(path.join(dir, "blobfiles")));
    expect(settingsFile()).toContain("offer_seed\t1\n");
    expect(settingsFile()).toContain("seed_direct\t1\n");
    expect(settingsFile()).toContain("update_hint\t0\n");
    expect(settingsFile()).not.toContain("node_on");
    expect(JSON.parse(fs.readFileSync(path.join(dir, "oxide", "node_config.json"), "utf8"))).toMatchObject({
      storage_limit_gb: 3,
      resource_level: "Light",
      operation_mode: "Simple",
    });
    expect(notes[notes.length - 1]).toBeNull();
  });

  it("pauses the node, offering nothing, while sharing is off", async () => {
    await make({ serve: false }).start();
    expect(settingsFile()).toContain("node_on\t0\n");
    expect(settingsFile()).not.toContain("offer_seed");
  });

  it("does not start, and says why, when the program cannot be had", async () => {
    const oxide = make({
      program: async () => {
        throw new Error("The LBRY Oxide download did not match its checksum, so it was not used.");
      },
    });
    expect(await oxide.start()).toBe(false);
    expect(oxide.running).toBe(false);
    expect(spawned).toEqual([]);
    expect(notes[notes.length - 1]).toMatch(/checksum/);
  });

  it("stops it with a signal, and notices when it stops by itself", async () => {
    const oxide = make();
    await oxide.start();
    await oxide.stop();
    expect(spawned[0].child.signals).toEqual([undefined]);
    expect(oxide.running).toBe(false);

    const second = make();
    await second.start();
    spawned[1].child.exit();
    expect(second.running).toBe(false);
    expect(notes[notes.length - 1]).toBe("LBRY Oxide stopped by itself.");
  });

  it("keeps the person's other Oxide settings, and a blob folder Oxide already has", () => {
    const file = path.join(dir, "node_settings.tsv");
    fs.writeFileSync(file, "seed_mb_day\t500\noffer_seed\t1\n");
    writeOxideSettings(file, { offer_seed: "", node_on: "0" });
    expect(fs.readFileSync(file, "utf8")).toBe("seed_mb_day\t500\nnode_on\t0\n");

    const config = path.join(dir, "node_config.json");
    fs.writeFileSync(config, JSON.stringify({ visible: false, storage_limit_gb: 10 }));
    writeOxideConfig(config, 0.5 * GIB);
    expect(JSON.parse(fs.readFileSync(config, "utf8"))).toMatchObject({ visible: false, storage_limit_gb: 1 });

    fs.mkdirSync(path.join(dir, "own", "blobs"), { recursive: true });
    linkBlobFolder(path.join(dir, "own"), path.join(dir, "blobfiles"));
    expect(fs.lstatSync(path.join(dir, "own", "blobs")).isSymbolicLink()).toBe(false);
  });
});

describe("choosing the seeding program", () => {
  it("is the built-in one unless the person chose Oxide", () => {
    expect(sanitizeSettings({}).engine).toBe("builtin");
    expect(sanitizeSettings({ engine: "oxide" }).engine).toBe("oxide");
    expect(sanitizeSettings({ engine: "/bin/sh" }).engine).toBe("builtin");
    expect(validateSettings({ engine: "oxide" })).toBeNull();
    expect(validateSettings({ engine: "other" })).toMatch(/builtin or oxide/);
  });

  it("stops one program and starts the other when the choice changes", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oxide-controller-"));
    const made: Array<{ engine: string; stopped: boolean }> = [];
    const controller = new SeederController(
      path.join(dir, "settings.json"),
      (settings, note) => {
        const record = { engine: settings.engine, stopped: false };
        made.push(record);
        let running = false;
        return {
          client: { call: async () => undefined },
          get running() {
            return running;
          },
          start: async () => {
            note(null);
            running = true;
            return true;
          },
          stop: async () => {
            running = false;
            record.stopped = true;
          },
        };
      },
      () => undefined
    );
    await controller.start();
    const saved = await controller.update({ engine: "oxide" });
    expect(saved.engine).toBe("oxide");
    await controller.stop();
    expect(made.map((item) => item.engine)).toEqual(["builtin", "oxide"]);
    expect(made.every((item) => item.stopped)).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).engine).toBe("oxide");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
