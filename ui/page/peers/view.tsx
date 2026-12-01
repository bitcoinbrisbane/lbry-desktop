// TEMPORARY: goes with electron/seeder, see bitcoinbrisbane/lbry-desktop#814.
import * as React from "react";
// @ts-expect-error - TS2792 - Cannot find module 'electron'.
import { ipcRenderer } from "electron";
import * as PAGES from "constants/pages";
import Button from "component/button";
import Card from "component/common/card";
import Page from "component/page";
import { seederApi, SeederApi, SeederPeers, SeederSettings, formatBytes } from "util/seeder";

// The page and button components are loosely typed.
const Action: any = Button;
const Screen: any = Page;

const REFRESH_MS = 5000;

type Props = {
  // Tests pass their own.
  api?: SeederApi;
  refreshMs?: number;
};

function ago(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 60) return __("%seconds% s ago", { seconds });
  if (seconds < 3600) return __("%minutes% min ago", { minutes: Math.round(seconds / 60) });
  return __("%hours% h ago", { hours: Math.round(seconds / 3600) });
}

export default function PeersPage(props: Props) {
  const api = React.useMemo(() => props.api || seederApi(ipcRenderer), [props.api]);
  const refreshMs = props.refreshMs ?? REFRESH_MS;
  const [settings, setSettings] = React.useState<SeederSettings | null>(null);
  const [peers, setPeers] = React.useState<SeederPeers | null>(null);
  const [failed, setFailed] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      const next = await api.getSettings();
      setSettings(next);
      setPeers(next.running ? await api.peers() : null);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [api]);

  React.useEffect(() => {
    load();
    const timer = setInterval(load, refreshMs);
    return () => clearInterval(timer);
  }, [load, refreshMs]);

  let notice: React.ReactNode = null;
  if (failed) notice = __("The seeder did not answer.");
  else if (settings && (settings.disabled || settings.forcedOff)) notice = __("The seeder is turned off.");
  else if (settings && !settings.running) notice = __("The seeder is not running.");
  else if (settings && !settings.enabled)
    notice = (
      <>
        {__('Seeding is off, so this computer is not on the network. Turn on "Help seed LBRY content" in')}{" "}
        <Action button="link" navigate={`/$/${PAGES.SETTINGS}`} label={__("Settings")} />.
      </>
    );

  return (
    <Screen className="card-stack">
      <Card
        title={__("Peers")}
        subtitle={__(
          "The nodes this computer knows on the LBRY network, and the people who have fetched content from it. This list stays on this computer."
        )}
        actions={notice ? <p className="help">{notice}</p> : undefined}
      />
      {peers && (
        <>
          <Card
            title={__("Nodes (%count%)", { count: peers.nodes.length })}
            subtitle={__("Found through the DHT, the most recently heard from first.")}
            actions={
              peers.nodes.length === 0 ? (
                <p className="help">{__("None yet. It can take a minute to join.")}</p>
              ) : (
                <div className="table__wrapper">
                  <table className="table table--stretch">
                    <thead>
                      <tr>
                        <th>{__("Address")}</th>
                        <th>{__("Node ID")}</th>
                        <th>{__("Last heard from")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {peers.nodes.map((node) => (
                        <tr key={node.id}>
                          <td>{node.address}</td>
                          <td>{node.id.slice(0, 12)}</td>
                          <td>{ago(node.last_seen)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            }
          />
          <Card
            title={__("Peers that fetched from you (%count%)", { count: peers.clients.length })}
            subtitle={__("Only while seeding is on.")}
            actions={
              peers.clients.length === 0 ? (
                <p className="help">{__("Nobody yet.")}</p>
              ) : (
                <div className="table__wrapper">
                  <table className="table table--stretch">
                    <thead>
                      <tr>
                        <th>{__("Address")}</th>
                        <th>{__("Blobs")}</th>
                        <th>{__("Sent")}</th>
                        <th>{__("Last seen")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {peers.clients.map((client) => (
                        <tr key={client.address}>
                          <td>{client.address}</td>
                          <td>{client.blobs}</td>
                          <td>{formatBytes(client.bytes)}</td>
                          <td>{ago(client.last_seen)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            }
          />
        </>
      )}
    </Screen>
  );
}
