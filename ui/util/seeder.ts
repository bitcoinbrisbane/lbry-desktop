// TEMPORARY: goes with electron/seeder, see bitcoinbrisbane/lbry-desktop#814.
// The renderer's side of the seeder (electron/seeder). Every seeder:* channel answers { ok, result } or
// { ok: false, error: { name, message } }; this turns that back into a resolved or rejected promise.
type IpcInvoker = { invoke(channel: string, ...args: any[]): Promise<any> };

export type SeederSettings = {
  enabled: boolean;
  maxBytes: number;
  // Off completely, by the person's choice or by LBRY_NO_SEEDER (forcedOff, which the setting cannot undo).
  disabled: boolean;
  forcedOff: boolean;
  running: boolean;
  // Which program seeds: the app's own, or LBRY Oxide, which the app downloads.
  engine: "builtin" | "oxide";
  // A download under way, or why the program did not start.
  note?: string | null;
};

// What the seeder has seen reach each port from outside. "unknown" is not "closed": nobody may have tried yet.
export type SeederReach = { state: "off" | "unknown" | "reachable"; inbound?: number; last_seen?: string };
export type SeederReachability = { tcp: SeederReach; udp: SeederReach };

export type SeederStatus = {
  reachability?: SeederReachability;
  blobs: number;
  size_bytes: number;
  limit_bytes: number;
  pinned?: number;
  pinned_bytes?: number;
  serving: { listening?: boolean; port?: number; served?: number; [key: string]: unknown };
  dht: { listening?: boolean; connected?: boolean; nodes?: number; announced?: number; [key: string]: unknown };
  // Only from LBRY Oxide: how it is sharing. giving is "bridge", "mesh" or "direct..."; reach "yes", "no", "unknown".
  oxide?: { role: string; giving: string; reach: string; served_bytes: number };
};

export type SeederNode = { id: string; address: string; last_seen: string };
export type SeederClientPeer = {
  address: string;
  connections: number;
  blobs: number;
  bytes: number;
  first_seen: string;
  last_seen: string;
};
export type SeederPeers = { nodes: SeederNode[]; clients: SeederClientPeer[] };

export type SeederPinJob = {
  sd_hash: string;
  state: "running" | "done" | "failed";
  total: number;
  have: number;
  failed: number;
  bytes: number;
  error?: string;
};
export type SeederPinnedStream = { sd_hash: string; blobs: number; bytes: number };

export type SeederSettingsPatch = {
  enabled?: boolean;
  maxBytes?: number;
  disabled?: boolean;
  engine?: "builtin" | "oxide";
};

export async function seederCall(ipc: IpcInvoker, channel: string, ...args: any[]): Promise<any> {
  const reply = await ipc.invoke(channel, ...args);
  if (reply && reply.ok) return reply.result;
  const error = new Error((reply && reply.error && reply.error.message) || "The seeder did not answer.");
  error.name = (reply && reply.error && reply.error.name) || "SeederError";
  throw error;
}

export const seederApi = (ipc: IpcInvoker) => ({
  getSettings: (): Promise<SeederSettings> => seederCall(ipc, "seeder:getSettings"),
  setSettings: (patch: SeederSettingsPatch): Promise<SeederSettings> => seederCall(ipc, "seeder:setSettings", patch),
  status: (): Promise<SeederStatus> => seederCall(ipc, "seeder:status"),
  peers: (): Promise<SeederPeers> => seederCall(ipc, "seeder:peers"),
  pin: (sdHash: string): Promise<SeederPinJob> => seederCall(ipc, "seeder:blob_pin", { sd_hash: sdHash }),
  pinJobs: (): Promise<SeederPinJob[]> => seederCall(ipc, "seeder:blob_pin_list"),
  pinned: (): Promise<SeederPinnedStream[]> => seederCall(ipc, "seeder:blob_pinned"),
  unpin: (sdHash: string): Promise<string> => seederCall(ipc, "seeder:blob_unpin", { sd_hash: sdHash }),
});

export type SeederApi = ReturnType<typeof seederApi>;

const GIB = 1024 * 1024 * 1024;
export const bytesToGb = (bytes: number) => Math.round((bytes / GIB) * 100) / 100;
export const gbToBytes = (gb: number) => Math.round(gb * GIB);

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < GIB) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / GIB).toFixed(2)} GB`;
}
