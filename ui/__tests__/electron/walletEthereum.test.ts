import {
  DEFAULT_ETH_RPC_URLS,
  ETHEREUM_TOKENS,
  EthereumReader,
  rpcUrlsFromEnvironment,
} from "../../../electron/wallet/ethereum";

const ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const hex = (value: bigint) => "0x" + value.toString(16);
const word = (value: bigint) => "0x" + value.toString(16).padStart(64, "0");

// A node that holds 12.5 USDT, 3 USDC, 1000.00000001 wLBC and 0.05 ETH for the address.
const HOLDINGS: Record<string, bigint> = {
  "0xdac17f958d2ee523a2206206994597c13d831ec7": 12_500_000n,
  "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": 3_000_000n,
  "0xb0f2c4f8b7c0f088f7844947ecbf1220bfca08c1": 100_000_000_001n,
};
const ETH = 50_000_000_000_000_000n;

function node(options: { chainId?: bigint; fail?: string; status?: number; reversed?: boolean; drop?: number } = {}) {
  const seen: { url: string; calls: any[] }[] = [];
  const fetchFn = async (url: string, init: any) => {
    const calls = JSON.parse(init.body);
    seen.push({ url, calls });
    if (options.fail && url.includes(options.fail)) throw new Error("connect ECONNREFUSED");
    if (options.status) return { ok: false, status: options.status, json: async () => ({}) };
    let replies = calls.map((call: any) => {
      if (call.method === "eth_chainId") return { jsonrpc: "2.0", id: call.id, result: hex(options.chainId ?? 1n) };
      if (call.method === "eth_getBalance") return { jsonrpc: "2.0", id: call.id, result: hex(ETH) };
      const token = String(call.params[0].to).toLowerCase();
      return { jsonrpc: "2.0", id: call.id, result: word(HOLDINGS[token] ?? 0n) };
    });
    if (options.reversed) replies = replies.reverse();
    if (options.drop !== undefined) replies = replies.filter((reply: any) => reply.id !== options.drop);
    return { ok: true, status: 200, json: async () => replies };
  };
  return { fetchFn, seen };
}

describe("EthereumReader", () => {
  it("reads ETH and every token in one batch", async () => {
    const { fetchFn, seen } = node();
    const overview = await new EthereumReader(["https://node.example/rpc"], fetchFn).overview(ADDRESS.toLowerCase());
    expect(overview.address).toBe(ADDRESS);
    expect(overview.chainId).toBe(1);
    expect(overview.source).toBe("node.example");
    expect(overview.balances.map((b) => [b.symbol, b.amount, b.raw])).toEqual([
      ["USDT", "12.5", "12500000"],
      ["USDC", "3.0", "3000000"],
      ["wLBC", "1000.00000001", "100000000001"],
      ["ETH", "0.05", "50000000000000000"],
    ]);
    expect(seen).toHaveLength(1);
    // balanceOf(address), with the address as one 32-byte word.
    const usdt = seen[0].calls.find((call) => call.method === "eth_call");
    expect(usdt.params).toEqual([
      {
        to: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
        data: "0x70a08231000000000000000000000000f39fd6e51aad88f6f4ce6ab8827279cfffb92266",
      },
      "latest",
    ]);
  });

  it("matches answers by id when the node sends them in another order", async () => {
    const { fetchFn } = node({ reversed: true });
    const overview = await new EthereumReader(["https://a.example"], fetchFn).overview(ADDRESS);
    expect(overview.balances.find((b) => b.symbol === "USDT")!.amount).toBe("12.5");
    expect(overview.balances.find((b) => b.symbol === "ETH")!.amount).toBe("0.05");
  });

  it("reads an empty answer as nothing held", async () => {
    const fetchFn = async (_url: string, init: any) => ({
      ok: true,
      status: 200,
      json: async () =>
        JSON.parse(init.body).map((call: any) => ({
          id: call.id,
          result: call.method === "eth_chainId" ? "0x1" : "0x",
        })),
    });
    const overview = await new EthereumReader(["https://a.example"], fetchFn).overview(ADDRESS);
    expect(overview.balances.every((b) => b.raw === "0")).toBe(true);
  });

  it("goes to the next node when one does not answer", async () => {
    const { fetchFn, seen } = node({ fail: "dead" });
    const overview = await new EthereumReader(["https://dead.example", "https://live.example"], fetchFn).overview(
      ADDRESS
    );
    expect(overview.source).toBe("live.example");
    expect(seen.map((one) => one.url)).toEqual(["https://dead.example", "https://live.example"]);
  });

  it("does not trust a node on another chain, one that errors or one that leaves an answer out", async () => {
    for (const options of [{ chainId: 137n }, { status: 429 }, { drop: 2 }]) {
      const { fetchFn } = node(options);
      await expect(new EthereumReader(["https://a.example"], fetchFn).overview(ADDRESS)).rejects.toThrow(
        /No Ethereum node answered/
      );
    }
    const refusing = async (_url: string, init: any) => ({
      ok: true,
      status: 200,
      json: async () => JSON.parse(init.body).map((call: any) => ({ id: call.id, error: { message: "rate limited" } })),
    });
    await expect(new EthereumReader(["https://a.example"], refusing).overview(ADDRESS)).rejects.toThrow(/rate limited/);
  });

  it("refuses what is not an address before asking anyone", async () => {
    const { fetchFn, seen } = node();
    await expect(new EthereumReader(["https://a.example"], fetchFn).overview("0x1234")).rejects.toThrow();
    // A wrong checksum is a mistyped address.
    await expect(
      new EthereumReader(["https://a.example"], fetchFn).overview("0xF39Fd6e51aad88F6F4ce6aB8827279cffFb92266")
    ).rejects.toThrow();
    expect(seen).toHaveLength(0);
  });

  it("knows USDT, USDC, wLBC and ETH", () => {
    expect(ETHEREUM_TOKENS.map((token) => [token.symbol, token.decimals])).toEqual([
      ["USDT", 6],
      ["USDC", 6],
      ["wLBC", 8],
      ["ETH", 18],
    ]);
  });

  it("takes other nodes from LBRY_ETH_RPC_URLS", () => {
    expect(rpcUrlsFromEnvironment({})).toEqual(DEFAULT_ETH_RPC_URLS);
    expect(
      rpcUrlsFromEnvironment({ LBRY_ETH_RPC_URLS: " https://one.example , http://localhost:8545,ftp://no, " })
    ).toEqual(["https://one.example", "http://localhost:8545"]);
    expect(rpcUrlsFromEnvironment({ LBRY_ETH_RPC_URLS: "nonsense" })).toEqual(DEFAULT_ETH_RPC_URLS);
  });
});
