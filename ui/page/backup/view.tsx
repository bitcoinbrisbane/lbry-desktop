import * as React from "react";
import Page from "component/page";
import WalletBackup from "component/walletBackup";
import WalletSeed from "component/walletSeed";

function BackupPage({ settingsPage = false }: { settingsPage?: boolean }) {
  const backout = settingsPage
    ? { title: __("Wallet backup"), backLabel: __("Back"), simpleTitle: __("Backup") }
    : undefined;

  return (
    // @ts-expect-error - TS2740 (ts-migration)
    <Page className="card-stack" settingsPage={settingsPage} backout={backout}>
      <WalletSeed />
      <WalletBackup />
    </Page>
  );
}

export default BackupPage;
