// Buying LBC with USDT, on chain. Three things happen, each a transaction the wallet's Ethereum account signs:
//
//   1. (first time only) USDT is approved for Permit2, the contract Uniswap takes tokens through;
//   2. USDT is swapped for wLBC in the wLBC/USDT pool on Uniswap V4;
//   3. the wLBC is burned through the lbc.exchange bridge, naming the LBC address to pay.
//
// The bridge then pays LBC 1:1 to that address (see ./buyRunner). This file is the chain half: what to send
// and how to read the answer. It holds no keys; the signer is handed in.
import {
  AbiCoder,
  Contract,
  Interface,
  MaxUint256,
  formatUnits,
  getAddress,
  keccak256,
  parseUnits,
  type ContractRunner,
  type Provider,
  type Signer,
  type TransactionReceipt,
} from "ethers";

/** Ethereum mainnet. Every address was read from the chain or from lbc.exchange's own configuration. */
export const BUY = {
  chainId: 1,
  usdt: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  wlbc: "0xB0F2C4f8b7c0f088f7844947EcBf1220bFCa08C1",
  bridge: "0xa3A3E8304C88b017153bA5dFCCDACCB7116a185f",
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
  universalRouter: "0x66a9893cC07D91D95644AEDD05D03f95e1dBA8Af",
  quoter: "0x52F0E24D1c21C8A0cB1e5a5dD6198556BD9E1203",
  stateView: "0x7fFE42C4a5DEeA5b0feC41C94C136Cf115597227",
  /** The only wLBC market: 0.25% fee, no hooks. wLBC sorts first, so buying it is one-for-zero. */
  poolKey: {
    currency0: "0xB0F2C4f8b7c0f088f7844947EcBf1220bFCa08C1",
    currency1: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
    fee: 2500,
    tickSpacing: 25,
    hooks: "0x0000000000000000000000000000000000000000",
  },
  poolId: "0xb94ad38df39255149c9491e1f28152989db850a9a47acf5b2eb6139ef437eba1",
  usdtDecimals: 6,
  wlbcDecimals: 8,
} as const;

/** The most the price may move against the buyer between the quote and the swap, in hundredths of a percent. */
export const DEFAULT_SLIPPAGE_BPS = 100;
export const MAX_SLIPPAGE_BPS = 1000;
/** How long a signed swap stays valid. */
const SWAP_VALID_SECONDS = 20 * 60;

// Universal Router commands and v4-periphery actions.
const COMMAND_PERMIT2_PERMIT = 0x0a;
const COMMAND_V4_SWAP = 0x10;
const ACTION_SWAP_EXACT_IN_SINGLE = 0x06;
const ACTION_SETTLE_ALL = 0x0c;
const ACTION_TAKE_ALL = 0x0f;

const POOL_KEY = "tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)";
const PERMIT_SINGLE =
  "tuple(tuple(address token,uint160 amount,uint48 expiration,uint48 nonce) details,address spender,uint256 sigDeadline)";

const QUOTER_ABI = [
  `function quoteExactInputSingle(tuple(${POOL_KEY} poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns (uint256 amountOut,uint256 gasEstimate)`,
];
const STATE_VIEW_ABI = [
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96,int24 tick,uint24 protocolFee,uint24 lpFee)",
];
// USDT's approve returns nothing, unlike the standard, so it is declared without a return value.
const USDT_ABI = [
  "function approve(address spender,uint256 value)",
  "function allowance(address owner,address spender) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
];
const TOKEN_ABI = [
  "function balanceOf(address owner) view returns (uint256)",
  "event Transfer(address indexed from,address indexed to,uint256 value)",
];
const PERMIT2_ABI = [
  "function allowance(address user,address token,address spender) view returns (uint160 amount,uint48 expiration,uint48 nonce)",
];
const ROUTER_ABI = ["function execute(bytes commands,bytes[] inputs,uint256 deadline) payable"];
const BRIDGE_ABI = [
  "function unwrap(uint256 amount,string lbcAddress)",
  "event Unwrap(uint256 indexed id,address indexed from,uint256 amount,string lbcAddress)",
];

const coder = AbiCoder.defaultAbiCoder();

export class BuyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BuyError";
  }
}

export interface BuyQuote {
  /** USDT paid, as typed and in its smallest unit. */
  usdt: string;
  usdtRaw: string;
  /** wLBC, and so LBC, the pool gives for it right now. */
  lbc: string;
  lbcRaw: string;
  /** The least that is accepted: below this the swap does not happen. */
  minLbc: string;
  minLbcRaw: string;
  slippageBps: number;
  /** USDT for one LBC in this buy, and in the pool before it. */
  price: number;
  poolPrice: number;
  /** How much dearer this buy is than the pool price, fee included: 0.01 is 1%. */
  priceImpact: number;
}

export interface BuyReadiness {
  usdtBalanceRaw: string;
  ethBalanceRaw: string;
  /** USDT has to be approved for Permit2 first: one more transaction, once. */
  needsApproval: boolean;
  /** An old, smaller approval has to be cleared first: USDT refuses to change a non-zero approval. */
  needsApprovalReset: boolean;
  /** A guess at the ETH all the transactions cost together, in wei. */
  estimatedFeeRaw: string;
  enoughUsdt: boolean;
  enoughEth: boolean;
}

/** USDT as typed ("25", "12.50") to its smallest unit. Refuses what is not a positive amount. */
export function parseUsdt(value: unknown): bigint {
  if (typeof value !== "string" || !/^\d+(\.\d{1,6})?$/.test(value.trim())) {
    throw new BuyError("Enter an amount of USDT, such as 25 or 12.50.");
  }
  const raw = parseUnits(value.trim(), BUY.usdtDecimals);
  if (raw <= 0n) throw new BuyError("Enter an amount of USDT above zero.");
  return raw;
}

/** The pool's id is the hash of its key; checked against the constant so a typo in either is caught. */
export function poolIdOf(key: typeof BUY.poolKey = BUY.poolKey): string {
  return keccak256(coder.encode([POOL_KEY], [[key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]]));
}

/** USDT for one wLBC at a pool price, for display. */
export function priceFromSqrt(sqrtPriceX96: bigint): number {
  const ratio = Number(sqrtPriceX96) / 2 ** 96;
  return ratio * ratio * 10 ** (BUY.wlbcDecimals - BUY.usdtDecimals);
}

/** The V4_SWAP input: swap exactly `amountIn` USDT, pay it, take no less than `minOut` wLBC. */
export function encodeSwap(amountIn: bigint, minOut: bigint): string {
  const key = BUY.poolKey;
  const actions = new Uint8Array([ACTION_SWAP_EXACT_IN_SINGLE, ACTION_SETTLE_ALL, ACTION_TAKE_ALL]);
  const params = [
    coder.encode(
      [`tuple(${POOL_KEY} poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,bytes hookData)`],
      [[[key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks], false, amountIn, minOut, "0x"]]
    ),
    coder.encode(["address", "uint256"], [key.currency1, amountIn]),
    coder.encode(["address", "uint256"], [key.currency0, minOut]),
  ];
  return coder.encode(["bytes", "bytes[]"], [actions, params]);
}

function contract(address: string, abi: string[], runner: ContractRunner) {
  return new Contract(address, abi, runner);
}

/** Reads a price for `usdt` from the pool. Nothing is signed or sent. */
export async function quoteBuy(
  provider: Provider,
  usdt: string,
  slippageBps: number = DEFAULT_SLIPPAGE_BPS
): Promise<BuyQuote> {
  const amountIn = parseUsdt(usdt);
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > MAX_SLIPPAGE_BPS) {
    throw new BuyError("The allowed price movement must be between 0.01% and 10%.");
  }
  const key = BUY.poolKey;
  const quoter = contract(BUY.quoter, QUOTER_ABI, provider);
  let out: bigint;
  try {
    [out] = await quoter.quoteExactInputSingle.staticCall([
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
      false,
      amountIn,
      "0x",
    ]);
  } catch {
    throw new BuyError("The pool cannot fill a buy of that size right now.");
  }
  if (out <= 0n) throw new BuyError("The pool gives nothing for that amount.");
  const slot0 = await contract(BUY.stateView, STATE_VIEW_ABI, provider).getSlot0(BUY.poolId);
  const minOut = (out * BigInt(10000 - slippageBps)) / 10000n;
  const poolPrice = priceFromSqrt(slot0.sqrtPriceX96);
  const price = Number(formatUnits(amountIn, BUY.usdtDecimals)) / Number(formatUnits(out, BUY.wlbcDecimals));
  return {
    usdt: formatUnits(amountIn, BUY.usdtDecimals),
    usdtRaw: amountIn.toString(),
    lbc: formatUnits(out, BUY.wlbcDecimals),
    lbcRaw: out.toString(),
    minLbc: formatUnits(minOut, BUY.wlbcDecimals),
    minLbcRaw: minOut.toString(),
    slippageBps,
    price,
    poolPrice,
    priceImpact: poolPrice > 0 ? Math.max(0, 1 - poolPrice / price) : 0,
  };
}

// Gas each step uses, rounded up from runs against a copy of mainnet (see the pull request).
const GAS = { approve: 60_000n, swap: 260_000n, unwrap: 90_000n };

/** Whether the account can do a buy of `amountIn`: balances, the approval, and a guess at the fee. */
export async function readiness(provider: Provider, owner: string, amountIn: bigint): Promise<BuyReadiness> {
  const usdt = contract(BUY.usdt, USDT_ABI, provider);
  const [balance, allowance, eth, fees] = await Promise.all([
    usdt.balanceOf(owner) as Promise<bigint>,
    usdt.allowance(owner, BUY.permit2) as Promise<bigint>,
    provider.getBalance(owner),
    provider.getFeeData(),
  ]);
  const needsApproval = allowance < amountIn;
  const needsApprovalReset = needsApproval && allowance > 0n;
  const gas = GAS.swap + GAS.unwrap + (needsApproval ? GAS.approve : 0n) + (needsApprovalReset ? GAS.approve : 0n);
  // Twice the going price, so the answer still holds when the network gets busier before the last step.
  const perGas = (fees.maxFeePerGas ?? fees.gasPrice ?? 0n) || 0n;
  const fee = gas * (fees.maxFeePerGas ? perGas : perGas * 2n);
  return {
    usdtBalanceRaw: balance.toString(),
    ethBalanceRaw: eth.toString(),
    needsApproval,
    needsApprovalReset,
    estimatedFeeRaw: fee.toString(),
    enoughUsdt: balance >= amountIn,
    enoughEth: eth >= fee,
  };
}

async function mined(sent: { wait: () => Promise<TransactionReceipt | null> }, what: string) {
  const receipt = await sent.wait();
  if (!receipt || receipt.status !== 1) throw new BuyError(`${what} did not go through on Ethereum.`);
  return receipt;
}

/**
 * Lets Permit2 take the account's USDT, if it cannot already take `amountIn`. Returns the transactions sent
 * (none, one, or two when an old approval had to be cleared first).
 */
export async function approveUsdt(signer: Signer, amountIn: bigint): Promise<string[]> {
  const owner = await signer.getAddress();
  const usdt = contract(BUY.usdt, USDT_ABI, signer);
  const allowance: bigint = await usdt.allowance(owner, BUY.permit2);
  if (allowance >= amountIn) return [];
  const hashes: string[] = [];
  if (allowance > 0n) {
    const reset = await usdt.approve(BUY.permit2, 0n);
    hashes.push(reset.hash);
    await mined(reset, "Clearing the old USDT approval");
  }
  const approve = await usdt.approve(BUY.permit2, MaxUint256);
  hashes.push(approve.hash);
  await mined(approve, "The USDT approval");
  return hashes;
}

/**
 * Swaps `amountIn` USDT for at least `minOut` wLBC, in one transaction: a signed Permit2 allowance for exactly
 * this amount and this router, then the swap. Returns the transaction and the wLBC that arrived.
 */
export async function swapUsdtForWlbc(
  signer: Signer,
  amountIn: bigint,
  minOut: bigint,
  now: number = Math.floor(Date.now() / 1000)
): Promise<{ hash: string; receivedRaw: bigint }> {
  if (minOut <= 0n) throw new BuyError("A swap needs a least amount to accept.");
  const owner = await signer.getAddress();
  const provider = signer.provider;
  if (!provider) throw new BuyError("No Ethereum connection.");
  const deadline = now + SWAP_VALID_SECONDS;
  const [, , nonce] = await contract(BUY.permit2, PERMIT2_ABI, provider).allowance(
    owner,
    BUY.usdt,
    BUY.universalRouter
  );
  const permit = {
    details: { token: BUY.usdt, amount: amountIn, expiration: deadline, nonce },
    spender: BUY.universalRouter,
    sigDeadline: deadline,
  };
  const signature = await signer.signTypedData(
    { name: "Permit2", chainId: BUY.chainId, verifyingContract: BUY.permit2 },
    {
      PermitDetails: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint160" },
        { name: "expiration", type: "uint48" },
        { name: "nonce", type: "uint48" },
      ],
      PermitSingle: [
        { name: "details", type: "PermitDetails" },
        { name: "spender", type: "address" },
        { name: "sigDeadline", type: "uint256" },
      ],
    },
    permit
  );
  const commands = new Uint8Array([COMMAND_PERMIT2_PERMIT, COMMAND_V4_SWAP]);
  const inputs = [
    coder.encode(
      [PERMIT_SINGLE, "bytes"],
      [[[BUY.usdt, amountIn, deadline, nonce], BUY.universalRouter, deadline], signature]
    ),
    encodeSwap(amountIn, minOut),
  ];
  const sent = await contract(BUY.universalRouter, ROUTER_ABI, signer).execute(commands, inputs, deadline);
  const receipt = await mined(sent, "The swap");
  const received = wlbcReceived(receipt, owner);
  if (received < minOut) throw new BuyError("The swap went through but less wLBC arrived than agreed.");
  return { hash: sent.hash, receivedRaw: received };
}

/** The wLBC a transaction moved to `owner`, read from its logs. */
export function wlbcReceived(receipt: Pick<TransactionReceipt, "logs">, owner: string): bigint {
  const token = new Interface(TOKEN_ABI);
  let total = 0n;
  for (const log of receipt.logs) {
    if (getAddress(log.address) !== BUY.wlbc) continue;
    let parsed;
    try {
      parsed = token.parseLog({ topics: [...log.topics], data: log.data });
    } catch {
      continue;
    }
    if (parsed && parsed.name === "Transfer" && getAddress(parsed.args.to) === getAddress(owner)) {
      total += parsed.args.value as bigint;
    }
  }
  return total;
}

/** Burns `amount` wLBC through the bridge, naming the LBC address to pay. Returns the burn transaction. */
export async function unwrapWlbc(signer: Signer, amount: bigint, lbcAddress: string): Promise<string> {
  if (amount <= 0n) throw new BuyError("There is no wLBC to turn into LBC.");
  if (typeof lbcAddress !== "string" || !/^[a-zA-Z0-9]{26,64}$/.test(lbcAddress)) {
    throw new BuyError("That is not an LBC address.");
  }
  const sent = await contract(BUY.bridge, BRIDGE_ABI, signer).unwrap(amount, lbcAddress);
  const receipt = await mined(sent, "Turning wLBC into LBC");
  const bridge = new Interface(BRIDGE_ABI);
  const burned = receipt.logs.some((log) => {
    if (getAddress(log.address) !== BUY.bridge) return false;
    try {
      const parsed = bridge.parseLog({ topics: [...log.topics], data: log.data });
      return parsed?.name === "Unwrap" && parsed.args.lbcAddress === lbcAddress && parsed.args.amount === amount;
    } catch {
      return false;
    }
  });
  if (!burned) throw new BuyError("The bridge did not record the burn.");
  return sent.hash;
}

/** wLBC the account holds, in its smallest unit. */
export async function wlbcBalance(provider: Provider, owner: string): Promise<bigint> {
  return contract(BUY.wlbc, TOKEN_ABI, provider).balanceOf(owner);
}
