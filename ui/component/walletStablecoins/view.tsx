import * as React from "react";
// @ts-expect-error - TS2792 - Cannot find module 'electron'. Did you mean to set the 'moduleResolution' option to 'node', or to add aliases to the 'paths' option?
import { ipcRenderer } from "electron";
import Button from "component/button";
import Card from "component/common/card";
import CopyableText from "component/copyableText";
import QRCode from "component/common/qr-code";
import { localWallet } from "util/wallet/localWallet";

type Status = { exists: boolean; locked: boolean; error?: string; ethAddress?: string };
type Balance = { symbol: string; name: string; amount: string };
type Overview = { address: string; balances: Balance[]; source: string };

// The operations this needs from the wallet in the main process (see ui/util/wallet/localWallet).
export type StablecoinApi = {
  status: () => Promise<Status>;
  ethereum: () => Promise<Overview>;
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

// "12.500000" reads as "12.5", "3.0" as "3", and what is not a plain number is left alone.
export function tidyAmount(amount: string): string {
  if (!/^\d+\.\d+$/.test(amount)) return amount;
  return amount.replace(/0+$/, "").replace(/\.$/, "");
}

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

  function refresh() {
    setLoading(true);
    setError(null);
    read();
  }

  // No wallet yet, or one that cannot be read: the setup card says so.
  if (!status || !status.exists || status.error) return null;

  const title = __("USDT and USDC");

  if (!address) {
    return (
      <Card
        title={title}
        subtitle={__(
          "Your wallet can also hold USDT and USDC on Ethereum, backed by the same recovery phrase. Unlock your wallet once to set this up."
        )}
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
              <tbody>
                {balances.map((balance) => (
                  <tr key={balance.symbol}>
                    <td>
                      <strong>{balance.symbol}</strong>
                      {balance.symbol === "ETH" && <span className="help"> {__("pays the network fee")}</span>}
                    </td>
                    <td className="table__item--align-right">{tidyAmount(balance.amount)}</td>
                  </tr>
                ))}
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
          {overview && <p className="help">{__("Balances from %source%.", { source: overview.source })}</p>}
        </React.Fragment>
      }
    />
  );
}
