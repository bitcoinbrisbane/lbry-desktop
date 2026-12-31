// The lbc.exchange bridge, as far as a buy needs it: told of a burn of wLBC on Ethereum, it pays the same
// amount of LBC to the address the burn names, once the burn has enough confirmations. Nothing here is
// trusted with money: the burn already names the address, and the payout is checked on the LBC side by the
// wallet's own balance.
export const DEFAULT_BRIDGE_API_URL =
  "https://faas-syd1-c274eac6.doserverless.co/api/v1/web/fn-c50fc3e2-222d-4f13-ab7e-6eca05bd715d/bridge";

export function bridgeUrlFromEnvironment(env: Record<string, string | undefined> = process.env): string {
  const value = (env.LBRY_BRIDGE_API_URL || "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(value) ? value : DEFAULT_BRIDGE_API_URL;
}

export type UnwrapState =
  | { status: "pending"; confirmations: number; required: number }
  | { status: "paid"; lbcTxid: string }
  /** The bridge will not pay this burn as it is (an address it cannot pay, an amount too small). */
  | { status: "refused"; error: string };

/** The bridge did not give an answer this time. Asking again later is right. */
export class BridgeBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeBusyError";
  }
}

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<{ status: number; json: () => Promise<any> }>;

// When a function runs out of time, DigitalOcean's gateway answers for it with { code: <32 hex>, error }.
const isGatewayReply = (data: any) =>
  data && typeof data.code === "string" && /^[0-9a-f]{32}$/.test(data.code) && typeof data.error === "string";

export class BridgeClient {
  constructor(
    private readonly url: string = bridgeUrlFromEnvironment(),
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
    private readonly timeoutMs: number = 60_000
  ) {}

  /** Tells the bridge of a burn, which also pays it when it is ready. Safe to repeat: a burn is paid once. */
  async unwrap(burnTxid: string): Promise<UnwrapState> {
    if (!/^0x[0-9a-fA-F]{64}$/.test(burnTxid)) throw new Error("That is not an Ethereum transaction id.");
    let status: number;
    let data: any;
    try {
      const reply = await this.fetchFn(`${this.url}/unwrap`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ burnTxid }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      status = reply.status;
      data = await reply.json().catch(() => ({}));
    } catch (e) {
      throw new BridgeBusyError(`The bridge could not be reached: ${(e as Error).message}`);
    }
    if (isGatewayReply(data)) throw new BridgeBusyError("The bridge took too long to answer.");
    if (data && data.status === "pending") {
      return {
        status: "pending",
        confirmations: Number(data.confirmations) || 0,
        required: Number(data.required) || 0,
      };
    }
    // The bridge has not seen the burn yet: its Ethereum node is a block or two behind ours.
    if (status === 404) return { status: "pending", confirmations: 0, required: 0 };
    if (status >= 500) throw new BridgeBusyError((data && data.error) || `The bridge answered ${status}.`);
    if (status >= 400) return { status: "refused", error: (data && data.error) || `The bridge answered ${status}.` };
    const payouts = data && Array.isArray(data.payouts) ? data.payouts : [];
    if (payouts.length === 0) throw new BridgeBusyError("The bridge gave no payout for the burn.");
    const refused = payouts.find((payout: any) => payout.status !== "paid");
    if (refused) return { status: "refused", error: String(refused.error || refused.status) };
    const lbcTxid = String(payouts[0].lbcTxid || "");
    if (!/^[0-9a-f]{64}$/i.test(lbcTxid)) throw new BridgeBusyError("The bridge gave no LBC transaction.");
    return { status: "paid", lbcTxid };
  }
}
