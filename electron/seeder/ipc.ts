// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
import type { SeederEngineClient } from "./controller";
import type { SeederSettings } from "./settings";

// The part of the controller this needs.
export interface SettingsSource {
  settings: SeederSettings;
  running: boolean;
  // Off completely by the environment (LBRY_NO_SEEDER), so the setting cannot turn it on.
  forcedOff?: boolean;
  // A download under way, or why the seeding program did not start.
  note?: string | null;
  update(patch: unknown): Promise<SeederSettings>;
}

// The part of Electron's ipcMain this needs, so the handlers can be tested without Electron.
export interface IpcHandleRegistry {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

// The channels are named after the seeder's RPC methods, which are the daemon's names, so when the daemon takes over
// only this file changes. Every one answers { ok: true, result } or { ok: false, error: { name, message } }, as the
// wallet:* channels do.
export function registerSeederIpc(
  ipcMain: IpcHandleRegistry,
  getClient: () => SeederEngineClient | null,
  settings?: SettingsSource
) {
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
  // Pinning names a stream by its sd_hash. The renderer cannot name peers to fetch from: the seeder finds them.
  handle("seeder:blob_pin", "blob_pin", (params) => ({ sd_hash: params.sd_hash }));
  handle("seeder:blob_pin_list", "blob_pin_list", () => ({}));
  handle("seeder:blob_unpin", "blob_unpin", (params) => ({ sd_hash: params.sd_hash }));
  handle("seeder:blob_pinned", "blob_pinned", () => ({}));
  handle("seeder:peers", "peers", () => ({}));
  // Reflecting names a stream by its sd_hash. The servers come from the seeder's own settings, never from the renderer.
  handle("seeder:blob_reflect", "blob_reflect", (params) => ({ sd_hash: params.sd_hash }));
  handle("seeder:blob_reflect_list", "blob_reflect_list", () => ({}));

  // The person's choices, kept by the main process. They are not the seeder's RPCs: the daemon will have its own
  // settings, so these are the part to point at the daemon's settings when it takes over.
  if (settings) {
    const describe = (current: SeederSettings) => ({
      ...current,
      running: settings.running,
      forcedOff: !!settings.forcedOff,
      note: settings.note || null,
    });
    ipcMain.handle("seeder:getSettings", () => ({ ok: true, result: describe(settings.settings) }));
    ipcMain.handle("seeder:setSettings", async (_event, params) => {
      const patch = (params || {}) as Record<string, unknown>;
      try {
        // Only these, so the renderer cannot send anything else.
        const next = await settings.update({
          ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
          ...(patch.maxBytes !== undefined ? { maxBytes: patch.maxBytes } : {}),
          ...(patch.disabled !== undefined ? { disabled: patch.disabled } : {}),
          ...(patch.engine !== undefined ? { engine: patch.engine } : {}),
        });
        return { ok: true, result: describe(next) };
      } catch (e) {
        const error = e as Error;
        return { ok: false, error: { name: error.name, message: error.message } };
      }
    });
  }
}
