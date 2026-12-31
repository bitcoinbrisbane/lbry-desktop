import React from "react";
import Page from "component/page";
import LbcSymbol from "component/common/lbc-symbol";
import WalletSetup from "component/walletSetup";
import WalletBuyLbc from "component/walletBuyLbc";

// Buying LBC with the wallet's own USDT, through Uniswap and the lbc.exchange bridge.
export default function BuyPage() {
  return (
    <Page
      noSideNavigation
      className="main--send"
      backout={{
        backoutLabel: __("Done"),
        // @ts-expect-error - TS2322 (ts-migration)
        title: (
          <>
            <LbcSymbol prefix={__("Buy")} size={28} />
          </>
        ),
      }}
    >
      <div className="card-stack">
        <WalletSetup />
        <WalletBuyLbc />
      </div>
    </Page>
  );
}
