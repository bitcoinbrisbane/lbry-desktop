import fs from "fs";
import os from "os";
import path from "path";
import { registerWalletIpc } from "../../../electron/wallet/ipc";
import { WalletService } from "../../../electron/wallet/service";
import { WalletStore } from "../../../electron/wallet/store";

const SEED = "carbon smart garage balance margin twelve chest sword toast envelope bottom stomach absent";

function setup() {
  const handlers: Record<string, (event: unknown, ...args: any[]) => Promise<any>> = {};
  const ipcMain: any = { handle: (channel: string, fn: any) => (handlers[channel] = fn) };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lbry-wallet-ipc-"));
  const store = new WalletStore(dir, { kdfCost: { N: 1 << 10, r: 8, p: 1 } });
  const service = new WalletService(store, async () => ({
    subscribeAddresses: async (a: string[]) => a.map(() => null),
  }));
  registerWalletIpc(ipcMain, store, service);
  const call = (channel: string, ...args: any[]) => handlers[channel]({}, ...args);
  return { call, handlers, dir };
}

describe("wallet IPC", () => {
  it("registers every channel", () => {
    expect(Object.keys(setup().handlers).sort()).toEqual([
      "wallet:accountList",
      "wallet:addressList",
      "wallet:addressUnused",
      "wallet:addresses",
      "wallet:balance",
      "wallet:changePassword",
      "wallet:create",
      "wallet:findLbrynet",
      "wallet:import",
      "wallet:importLbrynet",
      "wallet:lock",
      "wallet:reveal",
      "wallet:send",
      "wallet:status",
      "wallet:unlock",
    ]);
  });

  it("answers { ok, result } and { ok: false, error } so error names survive the trip", async () => {
    const { call, dir } = setup();
    try {
      expect(await call("wallet:status")).toEqual({ ok: true, result: { exists: false, locked: true } });

      const imported = await call("wallet:import", { password: "correct horse", mnemonic: SEED });
      expect(imported.ok).toBe(true);
      expect(imported.result.exists).toBe(true);
      expect(imported.result).not.toHaveProperty("mnemonic");

      const wrong = await call("wallet:unlock", "wrong password");
      expect(wrong).toEqual({ ok: false, error: { name: "WrongPasswordError", message: "Incorrect password" } });
      expect((await call("wallet:unlock", "correct horse")).result.locked).toBe(false);
      expect((await call("wallet:lock")).result.locked).toBe(true);

      const addresses = await call("wallet:addresses", 0, 0, 1);
      expect(addresses.result).toEqual([{ address: "bCqJrLHdoiRqEZ1whFZ3WHNb33bP34SuGx", chain: 0, index: 0 }]);

      expect((await call("wallet:addressUnused")).result).toBe("bCqJrLHdoiRqEZ1whFZ3WHNb33bP34SuGx");
      expect((await call("wallet:accountList")).result.lbc_mainnet).toHaveLength(1);
      expect((await call("wallet:addressList", { page_size: 3 })).result.items).toHaveLength(3);

      const again = await call("wallet:create", { password: "correct horse" });
      expect(again.ok).toBe(false);
      expect(again.error.name).toBe("WalletError");

      const noArguments = await call("wallet:import");
      expect(noArguments.ok).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not register the service channels without a service", () => {
    const handlers: Record<string, unknown> = {};
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lbry-wallet-ipc-"));
    registerWalletIpc({ handle: (channel: string, fn: any) => (handlers[channel] = fn) }, new WalletStore(dir));
    fs.rmSync(dir, { recursive: true, force: true });
    expect(handlers).not.toHaveProperty("wallet:addressUnused");
    expect(handlers).toHaveProperty("wallet:status");
  });
  describe("wallet:ethereum", () => {
    function setupWithEthereum() {
      const handlers: Record<string, (event: unknown, ...args: any[]) => Promise<any>> = {};
      const ipcMain: any = { handle: (channel: string, fn: any) => (handlers[channel] = fn) };
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lbry-wallet-ipc-"));
      const store = new WalletStore(dir, { kdfCost: { N: 1 << 10, r: 8, p: 1 } });
      const asked: string[] = [];
      const ethereum = {
        overview: async (address: string) => {
          asked.push(address);
          return { address, chainId: 1, balances: [], source: "node.example" };
        },
      };
      registerWalletIpc(ipcMain, store, undefined, ethereum);
      const call = (channel: string, ...args: any[]) => handlers[channel]({}, ...args);
      return { call, handlers, dir, asked };
    }

    it("is only there when a reader is given", () => {
      expect(setup().handlers["wallet:ethereum"]).toBeUndefined();
      expect(setupWithEthereum().handlers["wallet:ethereum"]).toBeDefined();
    });

    it("reads the account of the wallet, locked or not, and says so when there is none", async () => {
      const { call, dir, asked } = setupWithEthereum();
      try {
        expect(await call("wallet:ethereum")).toEqual({
          ok: false,
          error: { name: "WalletError", message: "There is no wallet yet." },
        });
        const imported = await call("wallet:import", { password: "correct horse", mnemonic: SEED });
        const address = imported.result.ethAddress;
        expect(address).toMatch(/^0x[0-9a-fA-F]{40}$/);

        // Still locked: the address is in the file.
        const overview = await call("wallet:ethereum");
        expect(overview).toEqual({ ok: true, result: { address, chainId: 1, balances: [], source: "node.example" } });
        expect(asked).toEqual([address]);

        // A wallet from before the account existed has to be unlocked once.
        const file = path.join(dir, "wallet.json");
        const old = JSON.parse(fs.readFileSync(file, "utf8"));
        delete old.ethAddress;
        fs.writeFileSync(file, JSON.stringify(old));
        expect((await call("wallet:ethereum")).error.name).toBe("WalletLockedError");
        await call("wallet:unlock", "correct horse");
        expect((await call("wallet:ethereum")).result.address).toBe(address);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
  describe("the buy channels", () => {
    it("are only there when a runner is given, and pass their arguments on", async () => {
      expect(setup().handlers["wallet:buyQuote"]).toBeUndefined();
      const handlers: Record<string, (event: unknown, ...args: any[]) => Promise<any>> = {};
      const ipcMain: any = { handle: (channel: string, fn: any) => (handlers[channel] = fn) };
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lbry-wallet-ipc-"));
      const seen: any[] = [];
      const buys: any = {
        quote: async (params: any) => (seen.push(["quote", params]), { quote: {}, ready: {} }),
        start: async (params: any) => (seen.push(["start", params]), { id: "1" }),
        convert: async () => (seen.push(["convert"]), { id: "2" }),
        list: () => [{ id: "1" }],
        refresh: async () => {
          throw Object.assign(new Error("A purchase is already under way."), { name: "BuyError" });
        },
      };
      try {
        registerWalletIpc(ipcMain, new WalletStore(dir), undefined, undefined, undefined, buys);
        expect(await handlers["wallet:buyQuote"]({}, { usdt: "25" })).toEqual({
          ok: true,
          result: { quote: {}, ready: {} },
        });
        expect(await handlers["wallet:buyStart"]({}, { usdt: "25", minLbcRaw: "1" })).toEqual({
          ok: true,
          result: { id: "1" },
        });
        expect(await handlers["wallet:buyStart"]({})).toEqual({ ok: true, result: { id: "1" } });
        expect(await handlers["wallet:buyConvert"]({})).toEqual({ ok: true, result: { id: "2" } });
        expect(await handlers["wallet:buys"]({})).toEqual({ ok: true, result: [{ id: "1" }] });
        expect(await handlers["wallet:buysRefresh"]({})).toEqual({
          ok: false,
          error: { name: "BuyError", message: "A purchase is already under way." },
        });
        expect(seen).toEqual([
          ["quote", { usdt: "25" }],
          ["start", { usdt: "25", minLbcRaw: "1" }],
          ["start", {}],
          ["convert"],
        ]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
