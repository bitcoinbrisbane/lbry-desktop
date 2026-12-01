// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
import type { SeederClient } from "./client";

// The part of Electron's ipcMain this needs, so the handlers can be tested without Electron.
export interface IpcHandleRegistry {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

// The channels are named after the seeder's RPC methods, which are the daemon's names, so when the daemon takes over
// only this file changes. Every one answers { ok: true, result } or { ok: false, error: { name, message } }, as the
// wallet:* channels do.
export function registerSeederIpc(ipcMain: IpcHandleRegistry, getClient: () => SeederClient | null) {
  const handle = (channel: string, method: string, pick: (params: any) => Record<string, unknown>) =>
    ipcMain.handle(channel, async (_event, params) => {
      const client = getClient();
      if (!client) return { ok: false, error: { name: "SeederUnavailable", message: "The seeder is not running" } };
      try {
        return { ok: true, result: await client.call(method, pick(params || {})) };
      } catch (e) {
        const error = e as Error;
        return { ok: false, error: { name: error.name, message: error.message } };
      }
    });

  // Only the parameters each method knows are passed on, so the renderer cannot send anything else.
  handle("seeder:status", "status", () => ({}));
  handle("seeder:blob_list", "blob_list", (params) => ({ page: params.page, page_size: params.page_size }));
  handle("seeder:blob_delete", "blob_delete", (params) => ({ blob_hash: params.blob_hash }));
  handle("seeder:blob_clean", "blob_clean", () => ({}));
}
