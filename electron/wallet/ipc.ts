import type { WalletStore } from "./store";
import type { WalletService } from "./service";
import type { EthereumReader } from "./ethereum";
import type { EthereumNodeSettings } from "./ethereumNodes";
import type { BuyRunner } from "./buyRunner";

// The part of Electron's ipcMain this needs, so the handlers can be tested without Electron.
export interface IpcHandleRegistry {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

// Every wallet:* channel answers { ok: true, result } or { ok: false, error: { name, message } }, because an
// error thrown in a handler reaches the renderer with its class name lost.
const named = (name: string, message: string) => Object.assign(new Error(message), { name });

export function registerWalletIpc(
  ipcMain: IpcHandleRegistry,
  store: WalletStore,
  service?: WalletService,
  ethereum?: Pick<EthereumReader, "overview">,
  nodes?: Pick<EthereumNodeSettings, "get" | "set">,
  buys?: Pick<BuyRunner, "quote" | "start" | "convert" | "list" | "refresh">
) {
  const handle = (channel: string, fn: (...args: any[]) => unknown) =>
    ipcMain.handle(channel, async (_event, ...args) => {
      try {
        return { ok: true, result: await fn(...args) };
      } catch (e) {
        const error = e as Error;
        return { ok: false, error: { name: error.name, message: error.message } };
      }
    });

  handle("wallet:status", () => store.status());
  handle("wallet:create", (options) => store.create(options || {}));
  handle("wallet:import", (options) => store.import(options || {}));
  handle("wallet:findLbrynet", () => store.findLbrynet());
  handle("wallet:importLbrynet", (password) => store.importLbrynet(password));
  handle("wallet:unlock", (password) => store.unlock(password));
  handle("wallet:lock", () => store.lock());
  handle("wallet:reveal", (password) => store.reveal(password));
  handle("wallet:changePassword", (oldPassword, newPassword) => store.changePassword(oldPassword, newPassword));
  handle("wallet:addresses", (chain, start, count) => store.addresses(chain, start, count));

  if (ethereum) {
    // The Ethereum account's address is in the wallet file, so its balances can be read while the wallet is locked.
    handle("wallet:ethereum", () => {
      const status = store.status();
      if (!status.exists) throw named("WalletError", "There is no wallet yet.");
      if (!status.ethAddress) {
        throw named("WalletLockedError", "Unlock your wallet once to set up its USDT and USDC account.");
      }
      return ethereum.overview(status.ethAddress);
    });
  }

  if (nodes) {
    handle("wallet:ethereumNodes", () => nodes.get());
    handle("wallet:setEthereumNodes", (urls) => nodes.set(urls));
  }

  if (buys) {
    handle("wallet:buyQuote", (params) => buys.quote(params || {}));
    handle("wallet:buyStart", (params) => buys.start(params || {}));
    handle("wallet:buyConvert", () => buys.convert());
    handle("wallet:buys", () => buys.list());
    handle("wallet:buysRefresh", () => buys.refresh());
  }

  if (service) {
    handle("wallet:addressUnused", (params) => service.addressUnused(params || {}));
    handle("wallet:addressList", (params) => service.addressList(params || {}));
    handle("wallet:accountList", () => service.accountList());
    handle("wallet:balance", () => service.balance());
    handle("wallet:send", (params) => service.send(params || {}));
  }
}
