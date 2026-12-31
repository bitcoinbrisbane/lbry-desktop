// Which Ethereum nodes the wallet reads from. Out of the box it uses free public nodes; a user can name their
// own instead, and then only those are asked, so the address is not shown to anyone else.
//
// File: <dir>/ethereum-nodes.json (mode 0600): { "rpcUrls": ["https://..."] }. Nothing in it is secret unless
// the URL carries an API key, which is why the mode is the wallet file's.
import fs from "fs";
import path from "path";
import { DEFAULT_ETH_RPC_URLS, rpcUrlsFromEnvironment } from "./ethereum";

export const MAX_ETHEREUM_NODES = 5;

export class EthereumNodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EthereumNodeError";
  }
}

export interface EthereumNodes {
  /** The user's own nodes. Empty when the defaults are in use. */
  custom: string[];
  /** The free public nodes used when the user names none. */
  defaults: string[];
}

/** A node address as it is kept: https anywhere, http only for this computer. */
export function cleanNodeUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new EthereumNodeError("Enter the address of an Ethereum node.");
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new EthereumNodeError(`"${value.trim()}" is not a web address.`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new EthereumNodeError("An Ethereum node must be an https address, or http on this computer.");
  }
  return url.toString();
}

export class EthereumNodeSettings {
  private readonly file: string;

  constructor(
    private readonly dir: string,
    private readonly defaults: string[] = rpcUrlsFromEnvironment()
  ) {
    this.file = path.join(dir, "ethereum-nodes.json");
  }

  /** The user's nodes, or none when the file is missing or cannot be read: the defaults then apply. */
  private custom(): string[] {
    try {
      const value = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (!value || !Array.isArray(value.rpcUrls)) return [];
      return value.rpcUrls.filter((url: unknown) => typeof url === "string").slice(0, MAX_ETHEREUM_NODES);
    } catch {
      return [];
    }
  }

  get(): EthereumNodes {
    return { custom: this.custom(), defaults: this.defaults.length ? this.defaults : DEFAULT_ETH_RPC_URLS };
  }

  /** The nodes to ask, in order: the user's own when there are any, and only those. */
  urls(): string[] {
    const { custom, defaults } = this.get();
    return custom.length ? custom : defaults;
  }

  /** Replaces the user's nodes. An empty list goes back to the defaults. */
  set(urls: unknown): EthereumNodes {
    if (!Array.isArray(urls)) throw new EthereumNodeError("Give a list of node addresses.");
    const cleaned = Array.from(new Set(urls.map(cleanNodeUrl)));
    if (cleaned.length > MAX_ETHEREUM_NODES) {
      throw new EthereumNodeError(`At most ${MAX_ETHEREUM_NODES} nodes can be kept.`);
    }
    if (cleaned.length === 0) {
      fs.rmSync(this.file, { force: true });
    } else {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const temporary = `${this.file}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify({ rpcUrls: cleaned }, null, 2) + "\n", { mode: 0o600 });
        fs.renameSync(temporary, this.file);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
    }
    return this.get();
  }
}
