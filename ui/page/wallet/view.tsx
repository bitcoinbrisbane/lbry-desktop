import React from "react";
import { useHistory } from "react-router";
import TxoList from "component/txoList";
import Page from "component/page";
import WalletBalance from "component/walletBalance";
import Spinner from "component/spinner";
import YrblWalletEmpty from "component/yrblWalletEmpty";
import WalletStablecoins from "component/walletStablecoins";
// @if TARGET='app'
import WalletSetup from "component/walletSetup";
// @endif

type Props = {
  history: {
    action: string;
    push: (arg1: string) => void;
    replace: (arg1: string) => void;
  };
  location: {
    search: string;
    pathname: string;
  };
  totalBalance: number | null | undefined;
};

const WalletPage = (props: Props) => {
  const {
    location: { search },
  } = useHistory();

  const { totalBalance } = props;
  const showIntro = totalBalance === 0;
  const loading = totalBalance === undefined;

  let content = (
    <>
      {loading && (
        <div className="main--empty">
          <Spinner delayed />
        </div>
      )}
      {!loading && (
        <>
          {showIntro ? (
            <div className="card-stack">
              <YrblWalletEmpty includeWalletLink />
              <WalletStablecoins />
            </div>
          ) : (
            <div className="card-stack">
              {/* @ts-expect-error - TS2741 (ts-migration) */}
              <WalletBalance />
              <WalletStablecoins />
              <TxoList search={search} />
            </div>
          )}
        </>
      )}
    </>
  );

  // @if TARGET='app'
  content = <WalletSetup>{content}</WalletSetup>;
  // @endif

  // @ts-expect-error - TS2740 (ts-migration)
  return <Page>{content}</Page>;
};

export default WalletPage;
