import * as React from "react";
// @ts-expect-error - TS2792 - Cannot find module 'electron'. Did you mean to set the 'moduleResolution' option to 'node', or to add aliases to the 'paths' option?
import { ipcRenderer } from "electron";
import Button from "component/button";
import Card from "component/common/card";
import CopyableText from "component/copyableText";
import QRCode from "component/common/qr-code";
import { Form, FormField } from "component/common/form";
import { localWallet } from "util/wallet/localWallet";

type Status = { exists: boolean; locked: boolean; error?: string; ethAddress?: string };
type Balance = { symbol: string; name: string; amount: string; usdtPrice?: number; usdtValue?: string };
type Overview = { address: string; balances: Balance[]; source: string };
type Nodes = { custom: string[]; defaults: string[] };

// The operations this needs from the wallet in the main process (see ui/util/wallet/localWallet).
export type StablecoinApi = {
  status: () => Promise<Status>;
  ethereum: () => Promise<Overview>;
  unlock: (password: string) => Promise<Status>;
  ethereumNodes: () => Promise<Nodes>;
  setEthereumNodes: (urls: string[]) => Promise<Nodes>;
};

type Props = {
  // Only tests pass these.
  wallet?: StablecoinApi;
  subscribe?: (listener: (status: Status) => void) => () => void;
};

const errorText = (e: any) => String((e && e.message) || e);

function subscribeToMainProcess(listener: (status: Status) => void) {
  const handler = (_event: unknown, status: Status) => listener(status);
  ipcRenderer.on("wallet:lockChanged", handler);
  return () => ipcRenderer.removeListener("wallet:lockChanged", handler);
}

// Dollar coins read as money: "1.0" is "1.00" and "12.500000" is "12.50", with more places only when they
// are not zero. Other coins lose the zeros nobody reads: "3.0" is "3". What is not a plain number is left alone.
const DOLLAR_COINS = ["USDT", "USDC"];

export function tidyAmount(amount: string, symbol?: string): string {
  if (!/^\d+(\.\d+)?$/.test(amount)) return amount;
  const [whole, places = ""] = amount.split(".");
  let kept = places.replace(/0+$/, "");
  if (symbol && DOLLAR_COINS.includes(symbol)) kept = kept.padEnd(2, "0");
  return kept ? `${whole}.${kept}` : whole;
}

// A price in USDT: cents for what costs a dollar or more, four significant figures for what costs less.
export function tidyPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return "";
  if (price >= 1) return price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return Number(price.toPrecision(4)).toString();
}

const money = (value: string | number) =>
  Number(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// The wallet's Ethereum account: where its USDT and USDC are, with wLBC and the ETH that pays the network fee.
export default function WalletStablecoins(props: Props) {
  const wallet = React.useMemo<StablecoinApi>(
    () => props.wallet || (localWallet(ipcRenderer) as StablecoinApi),
    [props.wallet]
  );
  const subscribe = props.subscribe || subscribeToMainProcess;

  const [status, setStatus] = React.useState<Status | null>(null);
  const [overview, setOverview] = React.useState<Overview | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [showQR, setShowQR] = React.useState(false);
  const [password, setPassword] = React.useState("");
  const [unlocking, setUnlocking] = React.useState(false);
  const [unlockError, setUnlockError] = React.useState<string | null>(null);
  const [nodes, setNodes] = React.useState<Nodes | null>(null);
  const [showNodes, setShowNodes] = React.useState(false);
  const [nodeText, setNodeText] = React.useState("");
  const [nodeError, setNodeError] = React.useState<string | null>(null);
  const [savingNodes, setSavingNodes] = React.useState(false);

  const address = status && status.ethAddress;

  React.useEffect(() => {
    let active = true;
    wallet
      .status()
      .then((s) => active && setStatus(s))
      .catch(() => {});
    // A wallet made before it had this account gets its address when it is unlocked.
    const stop = subscribe((s) => active && setStatus(s));
    return () => {
      active = false;
      stop();
    };
  }, [wallet, subscribe]);

  // Asks the main process for the balances. The answer, or the reason there is none, ends the wait.
  const read = React.useCallback(
    () =>
      wallet
        .ethereum()
        .then(
          (answer) => {
            setOverview(answer);
            setError(null);
          },
          (e) => setError(errorText(e))
        )
        .finally(() => setLoading(false)),
    [wallet]
  );

  React.useEffect(() => {
    if (address) read();
  }, [address, read]);

  React.useEffect(() => {
    let active = true;
    wallet
      .ethereumNodes()
      .then((answer) => {
        if (!active) return;
        setNodes(answer);
        setNodeText(answer.custom.join("\n"));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [wallet]);

  // Keeps the nodes typed one to a line, or goes back to the free ones, and reads the balances from them.
  async function saveNodes(urls: string[]) {
    setSavingNodes(true);
    setNodeError(null);
    try {
      const answer = await wallet.setEthereumNodes(urls);
      setNodes(answer);
      setNodeText(answer.custom.join("\n"));
      refresh();
    } catch (e) {
      setNodeError(errorText(e));
    } finally {
      setSavingNodes(false);
    }
  }

  const typedNodes = nodeText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  function refresh() {
    setLoading(true);
    setError(null);
    read();
  }

  // No wallet yet, or one that cannot be read: the setup card says so.
  if (!status || !status.exists || status.error) return null;

  const title = __("USDT and USDC");

  // Setting the account up needs the phrase once, so the password is asked for right here.
  async function setUp() {
    setUnlocking(true);
    setUnlockError(null);
    try {
      setStatus(await wallet.unlock(password));
      setPassword("");
    } catch (e) {
      setUnlockError(errorText(e));
    } finally {
      setUnlocking(false);
    }
  }

  if (!address) {
    return (
      <Card
        title={title}
        subtitle={__(
          "Your wallet can also hold USDT and USDC on Ethereum, backed by the same recovery phrase. Enter your wallet password once to set this up."
        )}
        actions={
          // @ts-expect-error - TS2769 - No overload matches this call.
          <Form onSubmit={setUp} className="section">
            <FormField
              type="password"
              name="wallet_stablecoins_password"
              label={__("Wallet password")}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {unlockError && <p className="error__text">{unlockError}</p>}
            <div className="section__actions">
              <Button
                // @ts-expect-error - TS2322 (ts-migration)
                button="primary"
                type="submit"
                label={unlocking ? __("Setting up...") : __("Set up USDT and USDC")}
                disabled={!password || unlocking}
              />
            </div>
          </Form>
        }
      />
    );
  }

  const balances = overview && overview.address === address ? overview.balances : null;

  return (
    <Card
      title={title}
      subtitle={__("Held on Ethereum, at an address backed by the same recovery phrase as your Credits.")}
      actions={
        <React.Fragment>
          {balances && (
            <table className="table table--condensed">
              <thead>
                <tr>
                  <th>{__("Coin")}</th>
                  <th className="table__item--align-right">{__("Balance")}</th>
                  <th className="table__item--align-right">{__("Price / USDT")}</th>
                  <th className="table__item--align-right">{__("Value / USDT")}</th>
                </tr>
              </thead>
              <tbody>
                {balances.map((balance) => (
                  <tr key={balance.symbol}>
                    <td>
                      <strong>{balance.symbol}</strong>
                      {balance.symbol === "ETH" && <span className="help"> {__("pays the network fee")}</span>}
                    </td>
                    <td className="table__item--align-right">{tidyAmount(balance.amount, balance.symbol)}</td>
                    <td className="table__item--align-right">
                      {balance.usdtPrice === undefined ? "-" : tidyPrice(balance.usdtPrice)}
                    </td>
                    <td className="table__item--align-right">
                      {balance.usdtValue === undefined ? "-" : money(balance.usdtValue)}
                    </td>
                  </tr>
                ))}
                {balances.some((balance) => balance.usdtValue !== undefined) && (
                  <tr>
                    <td colSpan={3}>
                      <strong>{__("Total")}</strong>
                    </td>
                    <td className="table__item--align-right">
                      <strong>
                        {money(balances.reduce((sum, balance) => sum + Number(balance.usdtValue || 0), 0))}
                      </strong>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
          {!balances && !error && <p className="help">{__("Reading your balances...")}</p>}
          {error && <p className="error__text">{__("Your balances could not be read: %error%", { error })}</p>}

          <CopyableText
            primaryButton
            label={__("Your Ethereum Address")}
            copyable={address}
            snackMessage={__("Address copied.")}
          />
          <p className="help">
            {__(
              "Send only USDT, USDC, wLBC or ETH on the Ethereum network to this address. Coins sent on another network will not arrive."
            )}
          </p>

          <div className="card__actions">
            <Button
              // @ts-expect-error - TS2322 (ts-migration)
              button="primary"
              label={__("Buy LBC")}
              navigate="/$/buy"
            />
            <Button
              // @ts-expect-error - TS2322 (ts-migration)
              button="secondary"
              label={loading ? __("Refreshing...") : __("Refresh")}
              onClick={refresh}
              disabled={loading}
            />
            <Button
              // @ts-expect-error - TS2322 (ts-migration)
              button="link"
              label={showQR ? __("Hide QR code") : __("Show QR code")}
              onClick={() => setShowQR(!showQR)}
            />
          </div>
          {showQR && <QRCode value={address} size={256} paddingTop />}
          {overview && (
            <p className="help">
              {__("Balances from %source%. Prices are the Uniswap pool prices against USDT.", {
                source: overview.source,
              })}
            </p>
          )}

          {nodes && (
            <div className="section">
              <p className="help">
                {nodes.custom.length
                  ? __("Reading from your own Ethereum node. No other node is asked.")
                  : __(
                      "Reading from free public Ethereum nodes. They see this address, as a block explorer would. You can use your own node instead."
                    )}{" "}
                <Button
                  // @ts-expect-error - TS2322 (ts-migration)
                  button="link"
                  label={showNodes ? __("Hide node settings") : __("Change node")}
                  onClick={() => setShowNodes(!showNodes)}
                />
              </p>
              {showNodes && (
                <React.Fragment>
                  <FormField
                    type="textarea"
                    name="ethereum_nodes"
                    label={__("Your Ethereum nodes, one address to a line")}
                    placeholder="https://"
                    value={nodeText}
                    onChange={(e) => setNodeText(e.target.value)}
                  />
                  {nodeError && <p className="error__text">{nodeError}</p>}
                  <div className="card__actions">
                    <Button
                      // @ts-expect-error - TS2322 (ts-migration)
                      button="primary"
                      label={savingNodes ? __("Saving...") : __("Use these nodes")}
                      onClick={() => saveNodes(typedNodes)}
                      disabled={savingNodes || typedNodes.length === 0}
                    />
                    <Button
                      // @ts-expect-error - TS2322 (ts-migration)
                      button="secondary"
                      label={__("Use the free nodes")}
                      onClick={() => saveNodes([])}
                      disabled={savingNodes || nodes.custom.length === 0}
                    />
                  </div>
                  <p className="help">
                    {__("The free nodes are: %nodes%.", {
                      nodes: nodes.defaults.map((url) => url.replace(/^https?:\/\//, "")).join(", "),
                    })}
                  </p>
                </React.Fragment>
              )}
            </div>
          )}
        </React.Fragment>
      }
    />
  );
}
