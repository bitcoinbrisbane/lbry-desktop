import {
  DEFAULT_ETH_RPC_URLS,
  ETHEREUM_TOKENS,
  EthereumReader,
  STATE_VIEW,
  usdtPriceFromSlot0,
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

  describe("prices", () => {
    // sqrtPriceX96 for a given token1-per-token0 raw ratio.
    const slot0 = (rawRatio: number) =>
      word(BigInt(Math.round(Math.sqrt(rawRatio) * 2 ** 48)) << 48n) + "0".repeat(192);
    const POOLS: Record<string, string> = {
      // wLBC (8 decimals) at 0.001 USDT: 0.001 * 10^6 / 10^8 raw.
      b94ad38df39255149c9491e1f28152989db850a9a47acf5b2eb6139ef437eba1: slot0(0.00001),
      // ETH (18) at 1,600 USDT.
      "72331fcb696b0151904c03584b66dc8365bc63f8a144d89a773384e3a579ca73": slot0(1600e6 / 1e18),
      // USDC at 1.0008.
      "8aa4e11cbdf30eedc92100f4c8a31ff748e201d44712cc8c90d189edaa8e4e47": slot0(1.0008),
    };
    const pricedNode = (broken?: string) => async (_url: string, init: any) => ({
      ok: true,
      status: 200,
      json: async () =>
        JSON.parse(init.body).map((call: any) => {
          if (call.method === "eth_chainId") return { id: call.id, result: "0x1" };
          if (call.method === "eth_getBalance") return { id: call.id, result: hex(ETH) };
          const to = String(call.params[0].to).toLowerCase();
          if (to === STATE_VIEW.toLowerCase()) {
            const pool = String(call.params[0].data).slice(10);
            expect(String(call.params[0].data).slice(0, 10)).toBe("0xc815641c");
            if (pool === broken) return { id: call.id, error: { message: "execution reverted" } };
            return { id: call.id, result: POOLS[pool] };
          }
          return { id: call.id, result: word(HOLDINGS[to] ?? 0n) };
        }),
    });

    it("prices every coin in USDT from its Uniswap pool, and values the balance", async () => {
      const overview = await new EthereumReader(["https://a.example"], pricedNode()).overview(ADDRESS);
      const by = Object.fromEntries(overview.balances.map((b) => [b.symbol, b]));
      expect(by.USDT).toMatchObject({ usdtPrice: 1, usdtValue: "12.50" });
      expect(by.USDC.usdtPrice).toBeCloseTo(1.0008, 6);
      expect(by.USDC.usdtValue).toBe("3.00");
      expect(by.wLBC.usdtPrice).toBeCloseTo(0.001, 8);
      expect(by.wLBC.usdtValue).toBe("1.00");
      expect(by.ETH.usdtPrice).toBeCloseTo(1600, 3);
      expect(by.ETH.usdtValue).toBe("80.00");
      // The pool is not part of what the card needs to know.
      expect(by.wLBC).not.toHaveProperty("usdtPool");
    });

    it("still gives the balances when a pool cannot be read", async () => {
      const node = pricedNode("b94ad38df39255149c9491e1f28152989db850a9a47acf5b2eb6139ef437eba1");
      const overview = await new EthereumReader(["https://a.example"], node).overview(ADDRESS);
      const wlbc = overview.balances.find((b) => b.symbol === "wLBC")!;
      expect(wlbc.amount).toBe("1000.00000001");
      expect(wlbc.usdtPrice).toBeUndefined();
      expect(wlbc.usdtValue).toBeUndefined();
      expect(overview.balances.find((b) => b.symbol === "ETH")!.usdtValue).toBe("80.00");
    });

    it("reads no price from an answer that is not one", () => {
      expect(usdtPriceFromSlot0("0x", 8)).toBeUndefined();
      expect(usdtPriceFromSlot0(undefined, 8)).toBeUndefined();
      expect(usdtPriceFromSlot0(word(0n), 8)).toBeUndefined();
    });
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
