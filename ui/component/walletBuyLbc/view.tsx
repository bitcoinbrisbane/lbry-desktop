import * as React from "react";
// @ts-expect-error - TS2792 - Cannot find module 'electron'. Did you mean to set the 'moduleResolution' option to 'node', or to add aliases to the 'paths' option?
import { ipcRenderer } from "electron";
import Button from "component/button";
import Card from "component/common/card";
import { Form, FormField } from "component/common/form";
import { localWallet } from "util/wallet/localWallet";
import { tidyAmount } from "component/walletStablecoins/view";

type Status = { exists: boolean; locked: boolean; error?: string; ethAddress?: string };
type Balance = { symbol: string; amount: string; raw: string };
type Overview = { address: string; balances: Balance[] };
type Quote = {
  usdt: string;
  lbc: string;
  minLbc: string;
  minLbcRaw: string;
  slippageBps: number;
  price: number;
  poolPrice: number;
  priceImpact: number;
};
type Ready = {
  needsApproval: boolean;
  estimatedFeeRaw: string;
  ethBalanceRaw: string;
  enoughUsdt: boolean;
  enoughEth: boolean;
};
export type Purchase = {
  id: string;
  createdAt: number;
  step: "approving" | "swapping" | "unwrapping" | "waiting" | "paid" | "failed";
  usdt?: string;
  lbc?: string;
  expectedLbc?: string;
  swapTxid?: string;
  burnTxid?: string;
  confirmations?: number;
  required?: number;
  lbcTxid?: string;
  error?: string;
  failedAt?: string;
};

// The operations this needs from the wallet in the main process (see ui/util/wallet/localWallet).
export type BuyApi = {
  status: () => Promise<Status>;
  unlock: (password: string) => Promise<Status>;
  ethereum: () => Promise<Overview>;
  buyQuote: (params: { usdt: string }) => Promise<{ quote: Quote; ready: Ready }>;
  buyStart: (params: { usdt: string; minLbcRaw: string; expectedLbc?: string }) => Promise<Purchase>;
  buyConvert: () => Promise<Purchase>;
  buys: () => Promise<Purchase[]>;
  buysRefresh: () => Promise<Purchase[]>;
};

type Props = {
  // Only tests pass these.
  wallet?: BuyApi;
  subscribe?: (listener: (status: Status) => void) => () => void;
  quoteDelayMs?: number;
  pollMs?: number;
};

const errorText = (e: any) => String((e && e.message) || e);
const UNDER_WAY = ["approving", "swapping", "unwrapping"];
// A buy this much dearer than the pool price gets a warning; the pool is small and large buys move it.
const IMPACT_WARNING = 0.05;

function subscribeToMainProcess(listener: (status: Status) => void) {
  const handler = (_event: unknown, status: Status) => listener(status);
  ipcRenderer.on("wallet:lockChanged", handler);
  return () => ipcRenderer.removeListener("wallet:lockChanged", handler);
}

/** Wei as ETH with six places, enough for a network fee. */
export function ethOf(raw: string): string {
  if (!/^\d+$/.test(raw)) return raw;
  const padded = raw.padStart(19, "0");
  const whole = padded.slice(0, -18);
  const places = padded.slice(-18, -12).replace(/0+$/, "");
  return places ? `${whole}.${places}` : whole;
}

/** LBC to whole credits when there are many, as nobody counts the hundred-millionths of 24,841 LBC. */
export function lbcOf(amount: string): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) return amount;
  return value >= 100
    ? Math.floor(value).toLocaleString("en-US")
    : value.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

const percent = (fraction: number) => `${(fraction * 100).toFixed(fraction < 0.1 ? 1 : 0)}%`;

/** Where a purchase stands, in a sentence. */
export function purchaseLine(purchase: Purchase): string {
  const lbc = purchase.lbc || purchase.expectedLbc;
  switch (purchase.step) {
    case "approving":
      return __("Approving USDT for the swap (first time only)...");
    case "swapping":
      return __("Swapping USDT for LBC on Uniswap...");
    case "unwrapping":
      return __("Sending the LBC to the bridge...");
    case "waiting":
      return purchase.required
        ? __("Waiting for Ethereum: %confirmations% of %required% confirmations. Your LBC arrives after that.", {
            confirmations: String(Math.min(purchase.confirmations || 0, purchase.required)),
            required: String(purchase.required),
          })
        : __("Waiting for Ethereum to confirm. Your LBC arrives after that.");
    case "paid":
      return __("Done: %lbc% LBC paid to your wallet.", { lbc: lbc ? lbcOf(lbc) : "" });
    default:
      return purchase.error || __("This purchase stopped.");
  }
}

export default function WalletBuyLbc(props: Props) {
  const wallet = React.useMemo<BuyApi>(() => props.wallet || (localWallet(ipcRenderer) as BuyApi), [props.wallet]);
  const subscribe = props.subscribe || subscribeToMainProcess;
  const quoteDelayMs = props.quoteDelayMs === undefined ? 500 : props.quoteDelayMs;
  const pollMs = props.pollMs === undefined ? 4000 : props.pollMs;

  const [status, setStatus] = React.useState<Status | null>(null);
  const [overview, setOverview] = React.useState<Overview | null>(null);
  const [amount, setAmount] = React.useState("");
  const [priced, setPriced] = React.useState<{ usdt: string; quote: Quote; ready: Ready } | null>(null);
  const [quoteError, setQuoteError] = React.useState<string | null>(null);
  const [purchases, setPurchases] = React.useState<Purchase[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [password, setPassword] = React.useState("");

  const address = status && status.ethAddress;
  const typed = amount.trim();
  const validAmount = /^\d+(\.\d{1,6})?$/.test(typed) && Number(typed) > 0;

  const loadBalances = React.useCallback(
    () =>
      wallet
        .ethereum()
        .then(setOverview)
        .catch(() => {}),
    [wallet]
  );

  React.useEffect(() => {
    let active = true;
    wallet
      .status()
      .then((s) => active && setStatus(s))
      .catch(() => {});
    // Purchases that were waiting when the app was last closed are asked about again.
    wallet
      .buysRefresh()
      .then((list) => active && setPurchases(list))
      .catch(() => {});
    const stop = subscribe((s) => active && setStatus(s));
    return () => {
      active = false;
      stop();
    };
  }, [wallet, subscribe]);

  React.useEffect(() => {
    if (address) loadBalances();
  }, [address, loadBalances]);

  // A price for what is typed, once the typing pauses.
  React.useEffect(() => {
    if (!address || !validAmount) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      wallet.buyQuote({ usdt: typed }).then(
        (answer) => {
          if (!active) return;
          setPriced({ usdt: typed, ...answer });
          setQuoteError(null);
        },
        (e) => {
          if (!active) return;
          setPriced(null);
          setQuoteError(errorText(e));
        }
      );
    }, quoteDelayMs);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [wallet, address, typed, validAmount, quoteDelayMs]);

  const unfinished = purchases.some((one) => UNDER_WAY.includes(one.step) || one.step === "waiting");
  const underWay = purchases.some((one) => UNDER_WAY.includes(one.step));

  // While something is in progress, look again every few seconds; balances follow when it changes.
  React.useEffect(() => {
    if (!unfinished) return undefined;
    let active = true;
    const timer = setInterval(() => {
      wallet
        .buys()
        .then((list) => {
          if (!active) return;
          setPurchases(list);
          if (!list.some((one) => UNDER_WAY.includes(one.step))) loadBalances();
        })
        .catch(() => {});
    }, pollMs);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [wallet, unfinished, pollMs, loadBalances]);

  if (!status || !status.exists || status.error) return null;

  if (!address) {
    return (
      <Card
        title={__("Buy LBC with USDT")}
        subtitle={__("Set up your USDT and USDC account on the Wallet page first.")}
      />
    );
  }

  const quote = priced && priced.usdt === typed && validAmount ? priced.quote : null;
  const ready = quote && priced ? priced.ready : null;
  const balanceOf = (symbol: string) => {
    const found = overview && overview.balances.find((balance) => balance.symbol === symbol);
    return found ? found.amount : null;
  };
  const usdt = balanceOf("USDT");
  const wlbc = balanceOf("wLBC");
  const holdsWlbc = wlbc !== null && Number(wlbc) > 0;

  async function unlock() {
    setBusy(true);
    setError(null);
    try {
      setStatus(await wallet.unlock(password));
      setPassword("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function begin(work: () => Promise<Purchase>) {
    setBusy(true);
    setError(null);
    try {
      const started = await work();
      setPurchases((list) => [started, ...list.filter((one) => one.id !== started.id)]);
      setAmount("");
      setPriced(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const buy = () =>
    quote && begin(() => wallet.buyStart({ usdt: typed, minLbcRaw: quote.minLbcRaw, expectedLbc: quote.lbc }));
  const convert = () => begin(() => wallet.buyConvert());

  let blocker: string | null = null;
  if (ready && !ready.enoughUsdt) blocker = __("There is not that much USDT in your account.");
  else if (ready && !ready.enoughEth) {
    blocker = __(
      "Your account needs about %fee% ETH for the Ethereum network fee and holds %have%. Send a little ETH to your Ethereum address first.",
      { fee: ethOf(ready.estimatedFeeRaw), have: ethOf(ready.ethBalanceRaw) }
    );
  }

  return (
    <React.Fragment>
      <Card
        title={__("Buy LBC with USDT")}
        subtitle={__(
          "Your USDT is swapped for LBC on Uniswap and paid into this wallet through the lbc.exchange bridge. It takes a few minutes."
        )}
        actions={
          <React.Fragment>
            {/* @ts-expect-error - TS2769 - No overload matches this call. */}
            <Form onSubmit={status.locked ? unlock : buy} className="section">
              <FormField
                type="text"
                name="buy_lbc_usdt"
                label={
                  usdt === null
                    ? __("USDT to spend")
                    : __("USDT to spend (you have %balance%)", { balance: tidyAmount(usdt, "USDT") })
                }
                placeholder="25.00"
                value={amount}
                disabled={underWay}
                onChange={(e) => setAmount(e.target.value)}
              />
              {typed && !validAmount && <p className="error__text">{__("Enter an amount such as 25 or 12.50.")}</p>}
              {validAmount && !quote && !quoteError && <p className="help">{__("Getting a price...")}</p>}
              {validAmount && quoteError && <p className="error__text">{quoteError}</p>}

              {quote && ready && (
                <table className="table table--condensed">
                  <tbody>
                    <tr>
                      <td>{__("You get about")}</td>
                      <td className="table__item--align-right">
                        <strong>{lbcOf(quote.lbc)} LBC</strong>
                      </td>
                    </tr>
                    <tr>
                      <td>{__("At the least")}</td>
                      <td className="table__item--align-right">{lbcOf(quote.minLbc)} LBC</td>
                    </tr>
                    <tr>
                      <td>{__("Price")}</td>
                      <td className="table__item--align-right">
                        {__("%price% USDT for 1,000 LBC", { price: (quote.price * 1000).toFixed(2) })}
                      </td>
                    </tr>
                    <tr>
                      <td>{__("Ethereum network fee, paid in ETH")}</td>
                      <td className="table__item--align-right">
                        {__("about %fee% ETH", { fee: ethOf(ready.estimatedFeeRaw) })}
                      </td>
                    </tr>
                  </tbody>
                </table>
              )}
              {quote && quote.priceImpact >= IMPACT_WARNING && (
                <p className="error__text">
                  {__(
                    "This buy is %impact% dearer than the pool's price, because the pool is small. A smaller amount gets a better price.",
                    { impact: percent(quote.priceImpact) }
                  )}
                </p>
              )}
              {quote && ready && ready.needsApproval && !blocker && (
                <p className="help">
                  {__("The first purchase also approves USDT for swapping, which is one extra transaction.")}
                </p>
              )}
              {blocker && <p className="error__text">{blocker}</p>}

              {status.locked && (
                <FormField
                  type="password"
                  name="buy_lbc_password"
                  label={__("Wallet password, to sign the purchase")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
              {error && <p className="error__text">{error}</p>}

              <div className="section__actions">
                {status.locked ? (
                  <Button
                    // @ts-expect-error - TS2322 (ts-migration)
                    button="primary"
                    type="submit"
                    label={busy ? __("Unlocking...") : __("Unlock wallet")}
                    disabled={!password || busy}
                  />
                ) : (
                  <Button
                    // @ts-expect-error - TS2322 (ts-migration)
                    button="primary"
                    type="submit"
                    label={busy ? __("Starting...") : __("Buy LBC")}
                    disabled={!quote || Boolean(blocker) || busy || underWay}
                  />
                )}
              </div>
              <p className="help">
                {__(
                  "The price is the pool's at the moment you buy. If it moves more than 1% against you first, the swap does not happen and you keep your USDT."
                )}
              </p>
            </Form>
          </React.Fragment>
        }
      />

      {holdsWlbc && !underWay && (
        <Card
          title={__("You hold %amount% wLBC", { amount: lbcOf(wlbc as string) })}
          subtitle={__(
            "wLBC is LBC on Ethereum. Turn it into LBC in this wallet through the bridge. This needs a little ETH for the network fee."
          )}
          actions={
            <div className="section__actions">
              <Button
                // @ts-expect-error - TS2322 (ts-migration)
                button="secondary"
                label={__("Turn wLBC into LBC")}
                onClick={convert}
                disabled={busy || status.locked}
              />
            </div>
          }
        />
      )}

      {purchases.length > 0 && (
        <Card
          title={__("Your purchases")}
          actions={
            <table className="table table--condensed">
              <tbody>
                {purchases.slice(0, 10).map((purchase) => (
                  <tr key={purchase.id} data-step={purchase.step}>
                    <td>
                      {purchase.usdt
                        ? __("%usdt% USDT", { usdt: tidyAmount(purchase.usdt, "USDT") })
                        : __("wLBC to LBC")}
                    </td>
                    <td className={purchase.step === "failed" ? "error__text" : undefined}>{purchaseLine(purchase)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        />
      )}
    </React.Fragment>
  );
}
