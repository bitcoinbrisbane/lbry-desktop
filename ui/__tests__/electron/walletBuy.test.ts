import fs from "fs";
import os from "os";
import path from "path";
import { AbiCoder, Interface, Wallet } from "ethers";
import {
  BUY,
  BuyError,
  encodeSwap,
  parseUsdt,
  poolIdOf,
  priceFromSqrt,
  unwrapWlbc,
  wlbcReceived,
} from "../../../electron/wallet/buyLbc";
import {
  BridgeBusyError,
  BridgeClient,
  bridgeUrlFromEnvironment,
  DEFAULT_BRIDGE_API_URL,
} from "../../../electron/wallet/bridgeApi";
import { BuyRunner, readableError, type BuyChain, type BuyRecord } from "../../../electron/wallet/buyRunner";
import { WalletLockedError } from "../../../electron/wallet/store";

const OWNER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const LBC_ADDRESS = "bCqJrLHdoiRqEZ1whFZ3WHNb33bP34SuGx";
const BURN = "0x" + "ab".repeat(32);
const LBC_TXID = "cd".repeat(32);

describe("the chain half of a buy", () => {
  it("reads USDT amounts as typed and refuses the rest", () => {
    expect(parseUsdt("25")).toBe(25_000_000n);
    expect(parseUsdt(" 12.50 ")).toBe(12_500_000n);
    expect(parseUsdt("0.000001")).toBe(1n);
    for (const bad of ["", "0", "0.00", "-5", "1e3", "1.0000001", "abc", "1,000", undefined, 25]) {
      expect(() => parseUsdt(bad)).toThrow(BuyError);
    }
  });

  it("has the pool id that its key hashes to", () => {
    expect(poolIdOf()).toBe(BUY.poolId);
    // wLBC sorts before USDT, which is why buying it is one-for-zero.
    expect(BigInt(BUY.poolKey.currency0) < BigInt(BUY.poolKey.currency1)).toBe(true);
    expect(BUY.poolKey.currency0).toBe(BUY.wlbc);
    expect(BUY.poolKey.currency1).toBe(BUY.usdt);
  });

  it("turns a pool price into USDT for one LBC", () => {
    // tick -115354, the pool's on 2026-12-31: about 0.00098 USDT.
    const sqrt = BigInt(Math.round(Math.sqrt(1.0001 ** -115354) * 2 ** 48)) << 48n;
    expect(priceFromSqrt(sqrt)).toBeCloseTo(0.000978, 5);
  });

  it("encodes the swap as: swap exactly in, pay all the USDT, take at least the minimum", () => {
    const coder = AbiCoder.defaultAbiCoder();
    const [actions, params] = coder.decode(["bytes", "bytes[]"], encodeSwap(25_000_000n, 2_459_288_257_348n));
    expect(actions).toBe("0x060c0f");
    const [swap] = coder.decode(
      [
        "tuple(tuple(address,address,uint24,int24,address) poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,bytes hookData)",
      ],
      params[0]
    );
    expect(swap.poolKey[0]).toBe(BUY.wlbc);
    expect(swap.poolKey[1]).toBe(BUY.usdt);
    expect(Number(swap.poolKey[2])).toBe(2500);
    expect(swap.zeroForOne).toBe(false);
    expect(swap.amountIn).toBe(25_000_000n);
    expect(swap.amountOutMinimum).toBe(2_459_288_257_348n);
    expect(coder.decode(["address", "uint256"], params[1]).toArray()).toEqual([BUY.usdt, 25_000_000n]);
    expect(coder.decode(["address", "uint256"], params[2]).toArray()).toEqual([BUY.wlbc, 2_459_288_257_348n]);
  });

  it("counts only wLBC that moved to the buyer", () => {
    const token = new Interface(["event Transfer(address indexed from,address indexed to,uint256 value)"]);
    const log = (address: string, to: string, value: bigint) => ({
      address,
      ...token.encodeEventLog("Transfer", ["0x000000000004444c5dc75cB358380D2e3dE08A90", to, value]),
    });
    const receipt: any = {
      logs: [
        log(BUY.wlbc, OWNER, 700n),
        log(BUY.wlbc, "0x9858EfFD232B4033E47d90003D41EC34EcaEda94", 5n),
        log(BUY.usdt, OWNER, 999n),
        { address: BUY.wlbc, topics: ["0x" + "11".repeat(32)], data: "0x" },
        log(BUY.wlbc, OWNER.toLowerCase(), 300n),
      ],
    };
    expect(wlbcReceived(receipt, OWNER)).toBe(1000n);
  });

  it("does not burn to something that is not an LBC address, or burn nothing", async () => {
    const signer: any = new Wallet("0x" + "11".repeat(32));
    await expect(unwrapWlbc(signer, 0n, LBC_ADDRESS)).rejects.toThrow(/no wLBC/);
    for (const bad of ["", "short", "has spaces in the address here ok", "<script>alert(1)</script>aaaaaa"]) {
      await expect(unwrapWlbc(signer, 1n, bad)).rejects.toThrow(/not an LBC address/);
    }
  });
});

describe("BridgeClient", () => {
  const client = (status: number, data: any, seen: any[] = []) =>
    new BridgeClient("https://bridge.example/api", async (url, init) => {
      seen.push({ url, body: JSON.parse(init.body), method: init.method });
      return { status, json: async () => data };
    });

  it("posts the burn and reads pending, paid and refused", async () => {
    const seen: any[] = [];
    expect(await client(202, { status: "pending", confirmations: 3, required: 12 }, seen).unwrap(BURN)).toEqual({
      status: "pending",
      confirmations: 3,
      required: 12,
    });
    expect(seen[0]).toEqual({ url: "https://bridge.example/api/unwrap", method: "POST", body: { burnTxid: BURN } });
    expect(await client(200, { payouts: [{ status: "paid", lbcTxid: LBC_TXID }] }).unwrap(BURN)).toEqual({
      status: "paid",
      lbcTxid: LBC_TXID,
    });
    expect(await client(200, { payouts: [{ status: "invalid_address", error: "bad checksum" }] }).unwrap(BURN)).toEqual(
      { status: "refused", error: "bad checksum" }
    );
    expect(await client(400, { error: "Burn transaction reverted" }).unwrap(BURN)).toEqual({
      status: "refused",
      error: "Burn transaction reverted",
    });
  });

  it("waits when the bridge has not seen the burn yet", async () => {
    expect(await client(404, { error: "Burn transaction not found on Ethereum" }).unwrap(BURN)).toEqual({
      status: "pending",
      confirmations: 0,
      required: 0,
    });
  });

  it("says the bridge is busy, to be asked again, when it gives no real answer", async () => {
    const gateway = { code: "c642eabd6e00cfa3f89a3fd4f29dc8e6", error: "There was an error processing your request." };
    await expect(client(400, gateway).unwrap(BURN)).rejects.toBeInstanceOf(BridgeBusyError);
    await expect(client(202, { ...gateway, error: "Response not yet ready." }).unwrap(BURN)).rejects.toBeInstanceOf(
      BridgeBusyError
    );
    await expect(client(502, {}).unwrap(BURN)).rejects.toBeInstanceOf(BridgeBusyError);
    await expect(client(200, { payouts: [] }).unwrap(BURN)).rejects.toBeInstanceOf(BridgeBusyError);
    await expect(client(200, { payouts: [{ status: "paid" }] }).unwrap(BURN)).rejects.toBeInstanceOf(BridgeBusyError);
    const down = new BridgeClient("https://bridge.example", async () => {
      throw new Error("getaddrinfo ENOTFOUND");
    });
    await expect(down.unwrap(BURN)).rejects.toBeInstanceOf(BridgeBusyError);
  });

  it("refuses what is not a transaction id without asking", async () => {
    const seen: any[] = [];
    await expect(client(200, {}, seen).unwrap("0x1234")).rejects.toThrow();
    expect(seen).toHaveLength(0);
  });

  it("takes another bridge from LBRY_BRIDGE_API_URL", () => {
    expect(bridgeUrlFromEnvironment({})).toBe(DEFAULT_BRIDGE_API_URL);
    expect(bridgeUrlFromEnvironment({ LBRY_BRIDGE_API_URL: "http://localhost:3233/bridge/" })).toBe(
      "http://localhost:3233/bridge"
    );
    expect(bridgeUrlFromEnvironment({ LBRY_BRIDGE_API_URL: "nonsense" })).toBe(DEFAULT_BRIDGE_API_URL);
  });
});

describe("BuyRunner", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "lbry-buys-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  type Setup = {
    locked?: boolean;
    noAddress?: boolean;
    ready?: Partial<Awaited<ReturnType<BuyChain["readiness"]>>>;
    fail?: "approve" | "swap" | "unwrap";
    wlbc?: bigint;
    bridge?: (burn: string) => Promise<any>;
  };

  function setup(options: Setup = {}) {
    const calls: string[] = [];
    const keys: Uint8Array[] = [];
    const chain: BuyChain = {
      parseUsdt,
      quoteBuy: async (_provider, usdt) => {
        calls.push(`quote ${usdt}`);
        return {
          usdt,
          usdtRaw: parseUsdt(usdt).toString(),
          lbc: "24841.29552877",
          lbcRaw: "2484129552877",
          minLbc: "24592.88257348",
          minLbcRaw: "2459288257348",
          slippageBps: 100,
          price: 0.001006,
          poolPrice: 0.001,
          priceImpact: 0.006,
        };
      },
      readiness: async () => ({
        usdtBalanceRaw: "200000000",
        ethBalanceRaw: "1000000000000000000",
        needsApproval: true,
        needsApprovalReset: false,
        estimatedFeeRaw: "700000000000000",
        enoughUsdt: true,
        enoughEth: true,
        ...options.ready,
      }),
      approveUsdt: async (_signer, amount) => {
        calls.push(`approve ${amount}`);
        if (options.fail === "approve")
          throw Object.assign(new Error("insufficient funds for gas"), { code: "INSUFFICIENT_FUNDS" });
        return ["0x" + "a1".repeat(32)];
      },
      swapUsdtForWlbc: async (_signer, amount, minOut) => {
        calls.push(`swap ${amount} ${minOut}`);
        if (options.fail === "swap") throw Object.assign(new Error("execution reverted"), { code: "CALL_EXCEPTION" });
        return { hash: "0x" + "b2".repeat(32), receivedRaw: 2_484_129_552_877n };
      },
      unwrapWlbc: async (_signer, amount, address) => {
        calls.push(`unwrap ${amount} ${address}`);
        if (options.fail === "unwrap") throw new BuyError("Turning wLBC into LBC did not go through on Ethereum.");
        return BURN;
      },
      wlbcBalance: async () => options.wlbc ?? 0n,
    };
    const store: any = {
      status: () => ({
        exists: true,
        locked: Boolean(options.locked),
        ...(options.noAddress ? {} : { ethAddress: OWNER }),
      }),
      withEthereumKey: (use: (key: Uint8Array) => any) => {
        if (options.locked) throw new WalletLockedError();
        const key = new Uint8Array(32).fill(7);
        keys.push(key);
        return use(key);
      },
    };
    const asked: string[] = [];
    let clock = 1_800_000_000_000;
    const make = () =>
      new BuyRunner({
        dir,
        store,
        chain,
        provider: async () => ({}) as any,
        lbcAddress: async () => LBC_ADDRESS,
        bridge: {
          unwrap: async (burn) => {
            asked.push(burn);
            return options.bridge ? options.bridge(burn) : { status: "pending", confirmations: 1, required: 12 };
          },
        },
        signer: (key) => ({ keyWasWhole: key.every((byte) => byte === 7) }) as any,
        now: () => clock++,
        pollMs: 0,
      });
    return { runner: make(), make, calls, keys, asked };
  }

  const START = { usdt: "25", minLbcRaw: "2459288257348", expectedLbc: "24841.29552877" };

  it("quotes while locked, for the wallet's own address", async () => {
    const { runner, calls } = setup({ locked: true });
    const { quote, ready } = await runner.quote({ usdt: "25" });
    expect(quote.lbc).toBe("24841.29552877");
    expect(ready.enoughEth).toBe(true);
    expect(calls).toEqual(["quote 25"]);
  });

  it("goes approve, swap, burn, then waits for the bridge, writing each step down", async () => {
    const { runner, calls, keys, asked } = setup();
    const started = await runner.start(START);
    expect(started.step).toBe("approving");
    expect(started.lbcAddress).toBe(LBC_ADDRESS);
    await runner.settled();
    expect(calls).toEqual(["approve 25000000", "swap 25000000 2459288257348", `unwrap 2484129552877 ${LBC_ADDRESS}`]);
    const [record] = runner.list();
    expect(record).toMatchObject({
      step: "waiting",
      usdt: "25.0",
      lbc: "24841.29552877",
      minLbc: "24592.88257348",
      approveTxids: ["0x" + "a1".repeat(32)],
      swapTxid: "0x" + "b2".repeat(32),
      burnTxid: BURN,
      confirmations: 1,
      required: 12,
    });
    expect(asked).toEqual([BURN]);
    // The copy of the key handed to the signer is wiped afterwards.
    expect(keys[0].every((byte) => byte === 0)).toBe(true);
    // The file is the user's alone and holds no key.
    const file = path.join(dir, "buys.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file, "utf8")).not.toMatch(/0707070707/);
  });

  it("skips the approval when USDT is already approved", async () => {
    const { runner, calls } = setup({ ready: { needsApproval: false } });
    expect((await runner.start(START)).step).toBe("swapping");
    await runner.settled();
    expect(calls[0]).toBe("swap 25000000 2459288257348");
  });

  it("is paid when the bridge says so, on a later ask", async () => {
    let paid = false;
    const { runner, asked } = setup({
      bridge: async () =>
        paid ? { status: "paid", lbcTxid: LBC_TXID } : { status: "pending", confirmations: 4, required: 12 },
    });
    await runner.start(START);
    await runner.settled();
    expect((await runner.refresh())[0]).toMatchObject({ step: "waiting", confirmations: 4 });
    paid = true;
    expect((await runner.refresh())[0]).toMatchObject({ step: "paid", lbcTxid: LBC_TXID });
    // Nothing more to ask.
    await runner.refresh();
    expect(asked).toHaveLength(3);
  });

  it("keeps waiting when the bridge is busy, and stops when it refuses", async () => {
    let answer: any = new BridgeBusyError("The bridge took too long to answer.");
    const { runner } = setup({
      bridge: async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    await runner.start(START);
    await runner.settled();
    expect(runner.list()[0]).toMatchObject({ step: "waiting", error: "The bridge took too long to answer." });
    answer = { status: "refused", error: "below dust" };
    const [record] = await runner.refresh();
    expect(record.step).toBe("failed");
    expect(record.failedAt).toBe("waiting");
    expect(record.error).toContain("below dust");
    expect(record.error).toContain(BURN);
  });

  it("needs the wallet unlocked, an address, a price, the USDT and the ETH", async () => {
    await expect(setup({ locked: true }).runner.start(START)).rejects.toBeInstanceOf(WalletLockedError);
    await expect(setup({ noAddress: true }).runner.start(START)).rejects.toThrow(/Unlock your wallet once/);
    await expect(setup().runner.start({ usdt: "25" })).rejects.toThrow(/Get a price first/);
    await expect(setup().runner.start({ ...START, minLbcRaw: "0" })).rejects.toThrow(/Get a price first/);
    await expect(setup().runner.start({ ...START, usdt: "lots" })).rejects.toThrow(/Enter an amount/);
    await expect(setup({ ready: { enoughUsdt: false } }).runner.start(START)).rejects.toThrow(/not that much USDT/);
    const short = setup({ ready: { enoughEth: false } });
    await expect(short.runner.start(START)).rejects.toThrow(/not enough ETH/);
    expect(short.calls).toEqual([]);
    expect(short.runner.list()).toEqual([]);
  });

  it("does one purchase at a time", async () => {
    const { runner } = setup();
    await runner.start(START);
    await expect(runner.start(START)).rejects.toThrow(/already under way/);
    await expect(runner.convert()).rejects.toThrow(/already under way/);
    await runner.settled();
    await runner.start(START);
    await runner.settled();
    expect(runner.list()).toHaveLength(2);
  });

  it("records where a purchase stopped, in words", async () => {
    const approve = setup({ fail: "approve" });
    await approve.runner.start(START);
    await approve.runner.settled();
    expect(approve.runner.list()[0]).toMatchObject({
      step: "failed",
      failedAt: "approving",
      error: "There is not enough ETH in the account for the network fee.",
    });

    const swap = setup({ fail: "swap" });
    await swap.runner.start(START);
    await swap.runner.settled();
    expect(swap.runner.list()[0].failedAt).toBe("swapping");
    expect(swap.runner.list()[0].error).toMatch(/price may have moved/);
    expect(swap.calls.some((call) => call.startsWith("unwrap"))).toBe(false);

    // After the swap the money is wLBC: the record says how to finish.
    const unwrap = setup({ fail: "unwrap" });
    await unwrap.runner.start(START);
    await unwrap.runner.settled();
    expect(unwrap.runner.list()[0]).toMatchObject({ failedAt: "unwrapping", lbc: "24841.29552877" });
    expect(unwrap.runner.list()[0].error).toMatch(/Turn wLBC into LBC/);
  });

  it("turns wLBC that is already there into LBC", async () => {
    const { runner, calls } = setup({ wlbc: 500_000_000n });
    const started = await runner.convert();
    expect(started).toMatchObject({ step: "unwrapping", lbc: "5.0" });
    expect(started.usdt).toBeUndefined();
    await runner.settled();
    expect(calls).toEqual([`unwrap 500000000 ${LBC_ADDRESS}`]);
    expect(runner.list()[0].step).toBe("waiting");
    await expect(setup({ wlbc: 0n }).runner.convert()).rejects.toThrow(/no wLBC/);
  });

  it("after a restart, marks a purchase caught mid-step as stopped and goes on waiting for a burn", async () => {
    const records: BuyRecord[] = [
      { id: "a", createdAt: 3, updatedAt: 3, step: "swapping", usdt: "25.0", lbcAddress: LBC_ADDRESS },
      { id: "b", createdAt: 2, updatedAt: 2, step: "waiting", lbcAddress: LBC_ADDRESS, burnTxid: BURN, lbc: "5.0" },
      { id: "c", createdAt: 1, updatedAt: 1, step: "paid", lbcAddress: LBC_ADDRESS, lbcTxid: LBC_TXID },
    ];
    fs.writeFileSync(path.join(dir, "buys.json"), JSON.stringify(records));
    const { runner, asked } = setup({ bridge: async () => ({ status: "paid", lbcTxid: LBC_TXID }) });
    const [a, b, c] = runner.list();
    expect(a).toMatchObject({ step: "failed", failedAt: "swapping" });
    expect(a.error).toMatch(/app was closed/);
    expect(b.step).toBe("waiting");
    expect(c.step).toBe("paid");
    expect((await runner.refresh())[1]).toMatchObject({ id: "b", step: "paid", lbcTxid: LBC_TXID });
    expect(asked).toEqual([BURN]);
  });

  it("starts empty when its file is missing or unreadable", () => {
    expect(setup().runner.list()).toEqual([]);
    fs.writeFileSync(path.join(dir, "buys.json"), "{ not json");
    expect(setup().runner.list()).toEqual([]);
  });
});

describe("readableError", () => {
  it("says what happened without the request ethers attaches", () => {
    expect(readableError(Object.assign(new Error("x"), { code: "NETWORK_ERROR" }))).toBe(
      "The Ethereum node stopped answering."
    );
    expect(readableError(Object.assign(new Error("long"), { shortMessage: "nonce too low" }))).toBe("nonce too low");
    expect(readableError(new BuyError("Enter an amount of USDT above zero."))).toBe(
      "Enter an amount of USDT above zero."
    );
  });
});
