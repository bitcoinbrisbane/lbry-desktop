import fs from "fs";
import os from "os";
import path from "path";
import { EthereumReader } from "../../../electron/wallet/ethereum";
import { EthereumNodeSettings, MAX_ETHEREUM_NODES, cleanNodeUrl } from "../../../electron/wallet/ethereumNodes";

const DEFAULTS = ["https://free-one.example", "https://free-two.example"];
let dir: string;
const file = () => path.join(dir, "ethereum-nodes.json");
const settings = () => new EthereumNodeSettings(dir, DEFAULTS);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lbry-eth-nodes-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("EthereumNodeSettings", () => {
  it("uses the free nodes until the user names their own, and then only those", () => {
    const nodes = settings();
    expect(nodes.get()).toEqual({ custom: [], defaults: DEFAULTS });
    expect(nodes.urls()).toEqual(DEFAULTS);
    expect(fs.existsSync(file())).toBe(false);

    expect(nodes.set([" https://mine.example/rpc ", "http://localhost:8545"])).toEqual({
      custom: ["https://mine.example/rpc", "http://localhost:8545/"],
      defaults: DEFAULTS,
    });
    expect(nodes.urls()).toEqual(["https://mine.example/rpc", "http://localhost:8545/"]);
    // Kept across restarts, in a file only the user can read: a URL may carry an API key.
    expect(settings().urls()).toEqual(["https://mine.example/rpc", "http://localhost:8545/"]);
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
  });

  it("goes back to the free nodes with an empty list", () => {
    const nodes = settings();
    nodes.set(["https://mine.example"]);
    expect(nodes.set([])).toEqual({ custom: [], defaults: DEFAULTS });
    expect(fs.existsSync(file())).toBe(false);
    expect(nodes.urls()).toEqual(DEFAULTS);
  });

  it("refuses what is not a node address and keeps what was there", () => {
    const nodes = settings();
    nodes.set(["https://mine.example"]);
    for (const bad of [
      ["http://plain.example"],
      ["ftp://files.example"],
      ["not a url"],
      [""],
      [42],
      "https://mine.example",
      Array.from({ length: MAX_ETHEREUM_NODES + 1 }, (_unused, i) => `https://n${i}.example`),
    ]) {
      expect(() => nodes.set(bad as any)).toThrow();
    }
    expect(nodes.urls()).toEqual(["https://mine.example/"]);
  });

  it("keeps each address once", () => {
    expect(settings().set(["https://mine.example", "https://mine.example/"]).custom).toEqual(["https://mine.example/"]);
  });

  it("falls back to the free nodes when the file cannot be read", () => {
    fs.writeFileSync(file(), "{ not json");
    expect(settings().urls()).toEqual(DEFAULTS);
    fs.writeFileSync(file(), JSON.stringify({ rpcUrls: "https://mine.example" }));
    expect(settings().urls()).toEqual(DEFAULTS);
  });

  it("allows http only on this computer", () => {
    expect(cleanNodeUrl("http://127.0.0.1:8545")).toBe("http://127.0.0.1:8545/");
    expect(cleanNodeUrl("http://[::1]:8545")).toBe("http://[::1]:8545/");
    expect(() => cleanNodeUrl("http://192.168.1.10:8545")).toThrow(/https/);
  });
});

describe("EthereumReader with a setting", () => {
  it("asks for the nodes each time, so a change applies at once", async () => {
    const asked: string[] = [];
    const fetchFn = async (url: string, init: any) => {
      asked.push(url);
      return {
        ok: true,
        status: 200,
        json: async () =>
          JSON.parse(init.body).map((call: any) => ({
            id: call.id,
            result: call.method === "eth_chainId" ? "0x1" : "0x0",
          })),
      };
    };
    const nodes = settings();
    const reader = new EthereumReader(() => nodes.urls(), fetchFn);
    const address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
    await reader.overview(address);
    nodes.set(["https://mine.example/rpc"]);
    await reader.overview(address);
    expect(asked).toEqual(["https://free-one.example", "https://mine.example/rpc"]);
  });
});
