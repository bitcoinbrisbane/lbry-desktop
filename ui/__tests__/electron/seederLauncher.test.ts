// TEMPORARY: goes with electron/seeder, see bitcoinbrisbane/lbry-desktop#814.
import { EventEmitter } from "events";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { SeederClient, SeederError } from "../../../electron/seeder/client";
import { registerSeederIpc } from "../../../electron/seeder/ipc";
import { DEFAULT_MAX_BYTES, SeederProcess, seederBinaryPath, ChildLike } from "../../../electron/seeder/process";

const CREDENTIALS = { username: "seeder", password: "pw" };

// A stand-in for the seeder's JSON-RPC server.
function startServer(handler: (body: any, request: http.IncomingMessage) => { status?: number; body?: unknown }) {
  const requests: Array<{ body: any; headers: http.IncomingHttpHeaders }> = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c) => chunks.push(c));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "null");
      requests.push({ body, headers: request.headers });
      const out = handler(body, request);
      response.writeHead(out.status ?? 200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(out.body ?? { jsonrpc: "2.0", id: body?.id, result: "ok" }));
    });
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

describe("SeederClient", () => {
  it("posts JSON-RPC with basic auth and the JSON-RPC content type, and returns the result", async () => {
    const server = await startServer(() => ({ body: { jsonrpc: "2.0", id: 1, result: { blobs: 3 } } }));
    const result = await new SeederClient(server.port, CREDENTIALS).call("status", { a: 1 });
    await server.close();

    expect(result).toEqual({ blobs: 3 });
    const { body, headers } = server.requests[0];
    expect(body).toMatchObject({ jsonrpc: "2.0", method: "status", params: { a: 1 } });
    expect(headers["content-type"]).toBe("application/json-rpc");
    expect(headers.authorization).toBe("Basic " + Buffer.from("seeder:pw").toString("base64"));
  });

  it("turns a JSON-RPC error into a SeederError with its code", async () => {
    const server = await startServer(() => ({ body: { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Blob not found" } } }));
    const error = (await new SeederClient(server.port, CREDENTIALS).call("blob_delete").catch((e) => e)) as SeederError;
    await server.close();
    expect(error).toBeInstanceOf(SeederError);
    expect(error.message).toBe("Blob not found");
    expect(error.code).toBe(-32602);
  });

  it("says so when the credentials are refused or the answer is not JSON", async () => {
    const refused = await startServer(() => ({ status: 401, body: "no" }));
    await expect(new SeederClient(refused.port, CREDENTIALS).call("status")).rejects.toThrow(/refused the credentials/);
    await refused.close();

    const notJson = http.createServer((_, response) => response.end("not json"));
    await new Promise<void>((resolve) => notJson.listen(0, "127.0.0.1", () => resolve()));
    await expect(new SeederClient((notJson.address() as { port: number }).port, CREDENTIALS).call("status")).rejects.toThrow(/not JSON/);
    notJson.close();
  });

  it("fails clearly when nothing is listening", async () => {
    const server = await startServer(() => ({}));
    const { port } = server;
    await server.close();
    await expect(new SeederClient(port, CREDENTIALS).call("status")).rejects.toThrow(/Cannot reach the seeder/);
  });
});

class FakeChild extends EventEmitter implements ChildLike {
  pid = 1234;
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  kill() {
    this.killed = true;
    this.emit("exit", null);
  }
}

describe("SeederProcess", () => {
  let dir: string;
  let binary: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "seeder-launch-"));
    binary = path.join(dir, "seeder");
    fs.writeFileSync(binary, "");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const make = (extra: Partial<ConstructorParameters<typeof SeederProcess>[0]> = {}) => {
    const spawned: Array<{ command: string; args: string[]; env: Record<string, string | undefined> }> = [];
    const child = new FakeChild();
    const seeder = new SeederProcess({
      binary,
      blobDirectory: path.join(dir, "blobs"),
      log: () => undefined,
      spawn: (command, args, options) => {
        spawned.push({ command, args, env: options.env });
        return child;
      },
      ...extra,
    });
    return { seeder, child, spawned };
  };

  it("starts the binary on loopback with its own credentials, the blob directory and a limit", () => {
    const { seeder, spawned } = make();
    expect(seeder.start()).toBe(true);
    expect(seeder.running).toBe(true);

    const [call] = spawned;
    expect(call.command).toBe(binary);
    expect(call.args).toEqual([
      "--listen",
      "127.0.0.1:5281",
      "--blob-dir",
      path.join(dir, "blobs"),
      "--max-bytes",
      String(DEFAULT_MAX_BYTES),
      "--exit-with-parent",
    ]);
    expect(call.env.ADMIN_USERNAME).toBe("seeder");
    expect(call.env.ADMIN_PASSWORD).toBe(seeder.credentials.password);
    expect(seeder.credentials.password).toMatch(/^[0-9a-f]{48}$/);
  });

  it("does not use the daemon's credentials", () => {
    const before = { ...process.env };
    process.env.ADMIN_USERNAME = "daemon";
    process.env.ADMIN_PASSWORD = "daemonpw";
    try {
      const { seeder, spawned } = make();
      seeder.start();
      expect(spawned[0].env.ADMIN_USERNAME).toBe("seeder");
      expect(spawned[0].env.ADMIN_PASSWORD).not.toBe("daemonpw");
    } finally {
      process.env.ADMIN_USERNAME = before.ADMIN_USERNAME;
      process.env.ADMIN_PASSWORD = before.ADMIN_PASSWORD;
      if (before.ADMIN_USERNAME === undefined) delete process.env.ADMIN_USERNAME;
      if (before.ADMIN_PASSWORD === undefined) delete process.env.ADMIN_PASSWORD;
    }
  });

  it("carries on without a seeder when there is no binary", () => {
    fs.rmSync(binary);
    const { seeder, spawned } = make();
    expect(seeder.start()).toBe(false);
    expect(seeder.running).toBe(false);
    expect(spawned).toHaveLength(0);
  });

  it("carries on when starting throws", () => {
    const { seeder } = make({
      spawn: () => {
        throw new Error("EACCES");
      },
    });
    expect(seeder.start()).toBe(false);
    expect(seeder.running).toBe(false);
  });

  it("is not running once the program exits or errors", () => {
    const { seeder, child } = make();
    seeder.start();
    child.emit("exit", 1);
    expect(seeder.running).toBe(false);

    const second = make();
    second.seeder.start();
    second.child.emit("error", new Error("boom"));
    expect(second.seeder.running).toBe(false);
  });

  it("stops by asking it to, and does not kill one that leaves", async () => {
    const server = await startServer((body) => {
      if (body.method === "stop") setTimeout(() => child.emit("exit", 0), 5);
      return {};
    });
    const { seeder, child } = make({ port: server.port });
    seeder.start();
    await seeder.stop();
    await server.close();

    expect(server.requests.map((r) => r.body.method)).toEqual(["stop"]);
    expect(child.killed).toBe(false);
    expect(seeder.running).toBe(false);
  });

  it("kills one that does not answer or does not leave", async () => {
    const server = await startServer(() => ({}));
    const { seeder, child } = make({ port: server.port, stopTimeoutMs: 20 });
    seeder.start();
    await seeder.stop();
    await server.close();

    expect(child.killed).toBe(true);
    expect(seeder.running).toBe(false);
  });

  it("stopping when it never started does nothing", async () => {
    const { seeder } = make();
    await expect(seeder.stop()).resolves.toBeUndefined();
  });
});

describe("seederBinaryPath", () => {
  it("prefers LBRY_SEEDER, then the static folder, with .exe on Windows", () => {
    expect(seederBinaryPath({ LBRY_SEEDER: "/x/seeder" }, "linux", "/res", "/static")).toBe("/x/seeder");
    expect(seederBinaryPath({}, "linux", "/res", "/static")).toBe(path.join("/static", "daemon", "seeder"));
    expect(seederBinaryPath({}, "win32", "/res", "/static")).toBe(path.join("/static", "daemon", "seeder.exe"));
    expect(seederBinaryPath({ NODE_ENV: "production" }, "darwin", "/res", "/static")).toBe(path.join("/res", "static/daemon", "seeder"));
  });
});

describe("registerSeederIpc", () => {
  function setup(client: { call: jest.Mock } | null) {
    const handlers = new Map<string, (event: unknown, ...args: any[]) => any>();
    registerSeederIpc({ handle: (channel, listener) => void handlers.set(channel, listener) }, () => client as any);
    return handlers;
  }

  it("registers a channel for each seeder method", () => {
    expect(Array.from(setup(null).keys()).sort()).toEqual(["seeder:blob_clean", "seeder:blob_delete", "seeder:blob_list", "seeder:blob_pin", "seeder:blob_pin_list", "seeder:blob_pinned", "seeder:blob_reflect", "seeder:blob_reflect_list", "seeder:blob_unpin", "seeder:peers", "seeder:status"]);
  });

  it("answers { ok: true, result } and passes only the parameters each method knows", async () => {
    const client = { call: jest.fn().mockResolvedValue({ items: [] }) };
    const handlers = setup(client);
    const reply = await handlers.get("seeder:blob_list")!({}, { page: 2, page_size: 5, extra: "dropped" });
    expect(reply).toEqual({ ok: true, result: { items: [] } });
    expect(client.call).toHaveBeenCalledWith("blob_list", { page: 2, page_size: 5 });

    await handlers.get("seeder:blob_delete")!({}, { blob_hash: "ab", other: 1 });
    expect(client.call).toHaveBeenLastCalledWith("blob_delete", { blob_hash: "ab" });
    await handlers.get("seeder:status")!({}, { sneaky: true });
    expect(client.call).toHaveBeenLastCalledWith("status", {});
  });

  it("pins by sd_hash only: the renderer cannot name the peers to fetch from", async () => {
    const client = { call: jest.fn().mockResolvedValue({ state: "running" }) } as any;
    const handlers = setup(client);
    await handlers.get("seeder:blob_pin")!({}, { sd_hash: "ab", peers: ["10.0.0.1:80"], other: 1 });
    expect(client.call).toHaveBeenLastCalledWith("blob_pin", { sd_hash: "ab" });
    await handlers.get("seeder:blob_pin_list")!({}, { page: 3 });
    expect(client.call).toHaveBeenLastCalledWith("blob_pin_list", {});
    await handlers.get("seeder:blob_unpin")!({}, { sd_hash: "ab", other: 1 });
    expect(client.call).toHaveBeenLastCalledWith("blob_unpin", { sd_hash: "ab" });
    await handlers.get("seeder:blob_reflect")!({}, { sd_hash: "ab", servers: ["evil:1"], other: 1 });
    expect(client.call).toHaveBeenLastCalledWith("blob_reflect", { sd_hash: "ab" });
    await handlers.get("seeder:blob_reflect_list")!({}, { page: 3 });
    expect(client.call).toHaveBeenLastCalledWith("blob_reflect_list", {});
    await handlers.get("seeder:blob_pinned")!({}, { page: 3 });
    expect(client.call).toHaveBeenLastCalledWith("blob_pinned", {});
  });

  it("answers { ok: false } with the error's name and message, since the class is lost over IPC", async () => {
    const client = { call: jest.fn().mockRejectedValue(new SeederError("Blob not found", -32602)) };
    const reply = await setup(client).get("seeder:blob_delete")!({}, { blob_hash: "x" });
    expect(reply).toEqual({ ok: false, error: { name: "SeederError", message: "Blob not found" } });
  });

  it("says the seeder is not running when there is no client", async () => {
    const reply = await setup(null).get("seeder:status")!({});
    expect(reply).toEqual({ ok: false, error: { name: "SeederUnavailable", message: "The seeder is not running" } });
  });
});
