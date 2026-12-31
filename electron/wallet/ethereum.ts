// Reads the wallet's Ethereum account: ETH (which pays the network fee) and the tokens the app knows. It only
// reads; nothing here holds a key.
//
// The balances come from public Ethereum nodes over JSON-RPC, tried in turn. Whoever runs the node sees the
// address that is asked about, as a block explorer would. A user can name their own nodes instead (see
// ./ethereumNodes); LBRY_ETH_RPC_URLS (comma separated) replaces the built-in defaults.
import { formatUnits, getAddress } from "ethers";

export interface TokenInfo {
  symbol: string;
  name: string;
  /** null for ETH itself. */
  address: string | null;
  decimals: number;
}

// Ethereum mainnet. wLBC is the lbc.exchange bridge's token: 8 decimals, one unit is one dewey.
export const ETHEREUM_TOKENS: TokenInfo[] = [
  { symbol: "USDT", name: "Tether USD", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
  { symbol: "USDC", name: "USD Coin", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
  { symbol: "wLBC", name: "Wrapped LBC", address: "0xB0F2C4f8b7c0f088f7844947EcBf1220bFCa08C1", decimals: 8 },
  { symbol: "ETH", name: "Ether", address: null, decimals: 18 },
];

export const DEFAULT_ETH_RPC_URLS = [
  "https://ethereum-rpc.publicnode.com",
  "https://rpc.mevblocker.io",
  "https://cloudflare-eth.com",
];

export const ETHEREUM_CHAIN_ID = 1;

export function rpcUrlsFromEnvironment(env: Record<string, string | undefined> = process.env): string[] {
  const named = (env.LBRY_ETH_RPC_URLS || "")
    .split(",")
    .map((url) => url.trim())
    .filter((url) => /^https?:\/\//.test(url));
  return named.length ? named : DEFAULT_ETH_RPC_URLS;
}

export interface TokenBalance {
  symbol: string;
  name: string;
  address: string | null;
  decimals: number;
  /** In the token's smallest unit, as a decimal string. */
  raw: string;
  /** In whole tokens, as a decimal string: "12.5". */
  amount: string;
}

export interface EthereumOverview {
  address: string;
  chainId: number;
  balances: TokenBalance[];
  /** The node that answered. */
  source: string;
}

export class EthereumError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EthereumError";
  }
}

type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<any>;
}>;

// balanceOf(address)
const BALANCE_OF = "0x70a08231";

const quantity = (value: unknown, what: string): bigint => {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]*$/.test(value))
    throw new EthereumError(`The node sent no ${what}.`);
  return value === "0x" ? 0n : BigInt(value);
};

export class EthereumReader {
  constructor(
    /** The nodes to ask, or a way to get them each time, so a change of the setting applies at once. */
    private readonly rpcUrls: string[] | (() => string[]) = rpcUrlsFromEnvironment(),
    private readonly fetchFn: Fetch = (globalThis as any).fetch,
    private readonly timeoutMs = 10_000,
    private readonly tokens: TokenInfo[] = ETHEREUM_TOKENS
  ) {}

  /** One batch of calls to one node. The answers are matched by id, as a node may reorder them. */
  private async batch(url: string, calls: { method: string; params: unknown[] }[]): Promise<unknown[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          calls.map((call, id) => ({ jsonrpc: "2.0", id, method: call.method, params: call.params }))
        ),
        signal: controller.signal,
      });
      if (!response.ok) throw new EthereumError(`The node answered ${response.status}.`);
      const replies = await response.json();
      if (!Array.isArray(replies)) throw new EthereumError("The node did not answer the batch.");
      return calls.map((_call, id) => {
        const reply = replies.find((one) => one && one.id === id);
        if (!reply) throw new EthereumError("The node left out an answer.");
        if (reply.error) throw new EthereumError(String(reply.error.message || "The node refused the call."));
        return reply.result;
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /** ETH and token balances of the address, at the latest block of the first node that answers. */
  async overview(address: string): Promise<EthereumOverview> {
    const account = getAddress(address);
    const calls = [
      { method: "eth_chainId", params: [] as unknown[] },
      ...this.tokens.map((token) =>
        token.address
          ? {
              method: "eth_call",
              params: [
                { to: token.address, data: BALANCE_OF + account.slice(2).toLowerCase().padStart(64, "0") },
                "latest",
              ],
            }
          : { method: "eth_getBalance", params: [account, "latest"] }
      ),
    ];
    const failures: string[] = [];
    for (const url of typeof this.rpcUrls === "function" ? this.rpcUrls() : this.rpcUrls) {
      try {
        const [chainId, ...results] = await this.batch(url, calls);
        if (quantity(chainId, "chain id") !== BigInt(ETHEREUM_CHAIN_ID)) {
          throw new EthereumError("The node is not on Ethereum mainnet.");
        }
        const balances = this.tokens.map((token, index) => {
          const raw = quantity(results[index], `${token.symbol} balance`);
          return { ...token, raw: raw.toString(), amount: formatUnits(raw, token.decimals) };
        });
        return { address: account, chainId: ETHEREUM_CHAIN_ID, balances, source: new URL(url).host };
      } catch (e) {
        const error = e as Error;
        failures.push(`${url}: ${error.name === "AbortError" ? "no answer in time" : error.message}`);
      }
    }
    throw new EthereumError(`No Ethereum node answered. ${failures.join("; ")}`);
  }
}
