// Runs a purchase of LBC with USDT from start to finish, and remembers where each one stands so it can be
// shown, and picked up again after the app was closed:
//
//   approving -> swapping -> unwrapping -> waiting (for the bridge) -> paid
//
// Every step up to "waiting" is a transaction signed here with the wallet's Ethereum key. A purchase that
// stops after the swap leaves wLBC in the account; convert() turns whatever wLBC is there into LBC.
//
// File: <dir>/buys.json (mode 0600). Amounts, addresses and transaction ids; nothing secret.
import fs from "fs";
import path from "path";
import { JsonRpcProvider, NonceManager, Wallet, formatUnits, hexlify, type Provider, type Signer } from "ethers";
import * as chain from "./buyLbc";
import { BUY, BuyError, DEFAULT_SLIPPAGE_BPS, type BuyQuote, type BuyReadiness } from "./buyLbc";
import { BridgeBusyError, type BridgeClient } from "./bridgeApi";
import { WalletError, type WalletStore } from "./store";

export type BuyStep = "approving" | "swapping" | "unwrapping" | "waiting" | "paid" | "failed";

export interface BuyRecord {
  id: string;
  createdAt: number;
  updatedAt: number;
  step: BuyStep;
  /** USDT paid. Absent when wLBC that was already there is turned into LBC. */
  usdt?: string;
  /** LBC the quote promised, and the least that was accepted. */
  expectedLbc?: string;
  minLbc?: string;
  /** The LBC address of this wallet that the bridge pays. */
  lbcAddress: string;
  approveTxids?: string[];
  swapTxid?: string;
  /** wLBC that arrived, which is the LBC the bridge pays. */
  lbc?: string;
  lbcRaw?: string;
  burnTxid?: string;
  confirmations?: number;
  required?: number;
  lbcTxid?: string;
  /** Why it stopped, and at which step. */
  error?: string;
  failedAt?: BuyStep;
}

/** The chain operations, so tests can stand in for Ethereum. */
export type BuyChain = Pick<
  typeof chain,
  "quoteBuy" | "readiness" | "approveUsdt" | "swapUsdtForWlbc" | "unwrapWlbc" | "wlbcBalance" | "parseUsdt"
>;

export interface BuyRunnerOptions {
  dir: string;
  store: Pick<WalletStore, "withEthereumKey" | "status">;
  /** An Ethereum connection, made when needed so a change of nodes applies. */
  provider: () => Promise<Provider>;
  /** A fresh LBC address of this wallet. */
  lbcAddress: () => Promise<string>;
  bridge: Pick<BridgeClient, "unwrap">;
  chain?: BuyChain;
  signer?: (key: Uint8Array, provider: Provider) => Signer;
  now?: () => number;
  /** How often a waiting purchase asks the bridge again. 0 turns the timer off (tests). */
  pollMs?: number;
}

const KEEP = 50;
const ACTIVE: BuyStep[] = ["approving", "swapping", "unwrapping"];

/** The first node that answers and is on Ethereum mainnet. */
export async function connectTo(urls: string[]): Promise<Provider> {
  const problems: string[] = [];
  for (const url of urls) {
    // No caching of answers: each step must see the chain as the step before it left it.
    const provider = new JsonRpcProvider(url, BUY.chainId, { staticNetwork: true, cacheTimeout: -1 });
    try {
      const chainId = await provider.send("eth_chainId", []);
      if (BigInt(chainId) === BigInt(BUY.chainId)) return provider;
      problems.push(`${url} is on another chain`);
    } catch (e) {
      problems.push(`${url}: ${(e as Error).message}`);
    }
    provider.destroy();
  }
  throw new BuyError(`No Ethereum node answered. ${problems.join("; ")}`);
}

/** What went wrong, in words fit to show. ethers' own messages carry the whole request. */
export function readableError(e: any): string {
  if (e instanceof BuyError || e instanceof WalletError) return e.message;
  if (e && e.code === "INSUFFICIENT_FUNDS") return "There is not enough ETH in the account for the network fee.";
  if (e && e.code === "CALL_EXCEPTION") {
    return "Ethereum refused the transaction. The price may have moved further than allowed; nothing was spent on it.";
  }
  if (e && (e.code === "NETWORK_ERROR" || e.code === "TIMEOUT" || e.code === "SERVER_ERROR")) {
    return "The Ethereum node stopped answering.";
  }
  return String((e && (e.shortMessage || e.message)) || e);
}

export class BuyRunner {
  private readonly file: string;
  private readonly chain: BuyChain;
  private readonly now: () => number;
  private readonly pollMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;

  constructor(private readonly options: BuyRunnerOptions) {
    this.file = path.join(options.dir, "buys.json");
    this.chain = options.chain || chain;
    this.now = options.now || Date.now;
    this.pollMs = options.pollMs === undefined ? 30_000 : options.pollMs;
    this.recover();
  }

  private read(): BuyRecord[] {
    try {
      const value = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  }

  private write(records: BuyRecord[]) {
    fs.mkdirSync(this.options.dir, { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(records.slice(0, KEEP), null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(temporary, this.file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  private save(record: BuyRecord): BuyRecord {
    record.updatedAt = this.now();
    const records = this.read().filter((one) => one.id !== record.id);
    this.write([record, ...records].sort((a, b) => b.createdAt - a.createdAt));
    return record;
  }

  /**
   * A purchase caught mid-step by the app closing cannot go on by itself: its transaction may or may not have
   * been sent. It is marked as stopped; a burn that was recorded goes on waiting for the bridge.
   */
  private recover() {
    const records = this.read();
    let changed = false;
    for (const record of records) {
      if (!ACTIVE.includes(record.step)) continue;
      record.failedAt = record.step;
      record.step = "failed";
      record.error = "The app was closed before this step finished. Check the account's balances before buying again.";
      record.updatedAt = this.now();
      changed = true;
    }
    if (changed) this.write(records);
    if (records.some((record) => record.step === "waiting")) this.schedule();
  }

  /** Newest first. */
  list(): BuyRecord[] {
    return this.read();
  }

  private address(): string {
    const status = this.options.store.status();
    if (!status.exists) throw new WalletError("There is no wallet yet.");
    if (!status.ethAddress) throw new WalletError("Unlock your wallet once to set up its USDT and USDC account.");
    return status.ethAddress;
  }

  /** A price for `usdt`, and whether the account can go through with it. Works while locked. */
  async quote(params: { usdt?: unknown; slippageBps?: unknown }): Promise<{ quote: BuyQuote; ready: BuyReadiness }> {
    const owner = this.address();
    const slippage = params.slippageBps === undefined ? DEFAULT_SLIPPAGE_BPS : Number(params.slippageBps);
    const provider = await this.options.provider();
    const quote = await this.chain.quoteBuy(provider, params.usdt as string, slippage);
    const ready = await this.chain.readiness(provider, owner, BigInt(quote.usdtRaw));
    return { quote, ready };
  }

  private requireIdle() {
    if (this.running) throw new BuyError("A purchase is already under way. Wait for it to finish.");
  }

  private signer(provider: Provider): Signer {
    return this.options.store.withEthereumKey((key) => {
      try {
        if (this.options.signer) return this.options.signer(key, provider);
        // The steps follow each other faster than a node's count of our transactions is sure to catch up, so
        // the transaction numbers are counted here.
        return new NonceManager(new Wallet(hexlify(key), provider));
      } finally {
        key.fill(0);
      }
    });
  }

  /**
   * Starts a purchase of `usdt` worth, accepting no less than `minLbcRaw` (from the quote the user saw). Returns
   * as soon as it is under way; list() shows how it goes. Needs the wallet unlocked.
   */
  async start(params: { usdt?: unknown; minLbcRaw?: unknown; expectedLbc?: unknown }): Promise<BuyRecord> {
    this.requireIdle();
    const owner = this.address();
    const amountIn = this.chain.parseUsdt(params.usdt);
    if (typeof params.minLbcRaw !== "string" || !/^[1-9]\d*$/.test(params.minLbcRaw)) {
      throw new BuyError("Get a price first.");
    }
    const minOut = BigInt(params.minLbcRaw);
    const provider = await this.options.provider();
    const signer = this.signer(provider);
    const ready = await this.chain.readiness(provider, owner, amountIn);
    if (!ready.enoughUsdt) throw new BuyError("There is not that much USDT in the account.");
    if (!ready.enoughEth) throw new BuyError("There is not enough ETH in the account for the network fee.");
    const lbcAddress = await this.options.lbcAddress();
    const record = this.save({
      id: `${this.now()}-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: this.now(),
      updatedAt: this.now(),
      step: ready.needsApproval ? "approving" : "swapping",
      usdt: formatUnits(amountIn, BUY.usdtDecimals),
      expectedLbc: typeof params.expectedLbc === "string" ? params.expectedLbc : undefined,
      minLbc: formatUnits(minOut, BUY.wlbcDecimals),
      lbcAddress,
    });
    const snapshot = { ...record };
    this.run(record, async () => {
      if (record.step === "approving") {
        record.approveTxids = await this.chain.approveUsdt(signer, amountIn);
        record.step = "swapping";
        this.save(record);
      }
      const swap = await this.chain.swapUsdtForWlbc(signer, amountIn, minOut);
      record.swapTxid = swap.hash;
      record.lbcRaw = swap.receivedRaw.toString();
      record.lbc = formatUnits(swap.receivedRaw, BUY.wlbcDecimals);
      record.step = "unwrapping";
      this.save(record);
      await this.burn(record, signer, swap.receivedRaw);
    });
    return snapshot;
  }

  /** Turns all the wLBC in the account into LBC: the way on for a purchase that stopped after its swap. */
  async convert(): Promise<BuyRecord> {
    this.requireIdle();
    const owner = this.address();
    const provider = await this.options.provider();
    const signer = this.signer(provider);
    const amount = await this.chain.wlbcBalance(provider, owner);
    if (amount <= 0n) throw new BuyError("There is no wLBC in the account.");
    const lbcAddress = await this.options.lbcAddress();
    const record = this.save({
      id: `${this.now()}-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: this.now(),
      updatedAt: this.now(),
      step: "unwrapping",
      lbcRaw: amount.toString(),
      lbc: formatUnits(amount, BUY.wlbcDecimals),
      lbcAddress,
    });
    const snapshot = { ...record };
    this.run(record, () => this.burn(record, signer, amount));
    return snapshot;
  }

  private async burn(record: BuyRecord, signer: Signer, amount: bigint) {
    record.burnTxid = await this.chain.unwrapWlbc(signer, amount, record.lbcAddress);
    record.step = "waiting";
    this.save(record);
    await this.ask(record);
    this.schedule();
  }

  private run(record: BuyRecord, work: () => Promise<void>) {
    this.running = work()
      .catch((e) => {
        record.failedAt = record.step;
        record.step = "failed";
        record.error = readableError(e);
        // After the swap the money is wLBC in the account, not lost: say so.
        if (record.failedAt === "unwrapping") {
          const reason = record.error.replace(/[.\s]*$/, "");
          record.error = `${reason}. Your wLBC is in the account; choose "Turn wLBC into LBC" to finish.`;
        }
        this.save(record);
      })
      .finally(() => {
        this.running = null;
      });
  }

  /** Waits for the purchase under way, if any. For tests and for quitting cleanly. */
  async settled(): Promise<void> {
    await this.running;
  }

  /** Asks the bridge about one burn and records the answer. A bridge that is busy is asked again later. */
  private async ask(record: BuyRecord) {
    if (!record.burnTxid) return;
    try {
      const state = await this.options.bridge.unwrap(record.burnTxid);
      if (state.status === "pending") {
        record.confirmations = state.confirmations;
        record.required = state.required;
      } else if (state.status === "paid") {
        record.step = "paid";
        record.lbcTxid = state.lbcTxid;
        delete record.error;
      } else {
        record.step = "failed";
        record.failedAt = "waiting";
        record.error = `The bridge did not pay: ${state.error}. Contact lbc.exchange with the burn transaction ${record.burnTxid}.`;
      }
    } catch (e) {
      if (!(e instanceof BridgeBusyError)) throw e;
      record.error = e.message;
    }
    this.save(record);
  }

  /** Asks the bridge about every purchase that is waiting. Returns the list afterwards. */
  async refresh(): Promise<BuyRecord[]> {
    for (const record of this.read().filter((one) => one.step === "waiting")) await this.ask(record);
    const records = this.read();
    if (records.some((record) => record.step === "waiting")) this.schedule();
    return records;
  }

  private schedule() {
    if (this.timer || this.pollMs <= 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.refresh().catch(() => this.schedule());
    }, this.pollMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
