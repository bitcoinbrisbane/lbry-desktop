// TEMPORARY: goes with electron/seeder, see bitcoinbrisbane/lbry-desktop#814.
import * as React from "react";
// @ts-expect-error - TS2792 - Cannot find module 'electron'.
import { ipcRenderer } from "electron";
import Button from "component/button";
import Card from "component/common/card";
import { FormField } from "component/common/form";
import SettingsRow from "component/settingsRow";
import { SEEDER_SETTINGS_CHANGED } from "effects/use-seeder-available";
import {
  seederApi,
  SeederApi,
  SeederPinnedStream,
  SeederSettings,
  SeederSettingsPatch,
  SeederStatus,
  bytesToGb,
  gbToBytes,
  formatBytes,
} from "util/seeder";

// The form components are loosely typed; these keep the props honest here without a directive on every line.
const Field: any = FormField;
const Action: any = Button;

// The LBRY Oxide release the main process downloads (electron/seeder/oxideRelease.ts).
const OXIDE_VERSION = "0.8.2";

const REFRESH_MS = 5000;
const MIN_GB = 0.1;
const MAX_GB = 10240;

type Props = {
  // Tests pass their own.
  api?: SeederApi;
  refreshMs?: number;
};

export default function SettingSeeder(props: Props) {
  const api = React.useMemo(() => props.api || seederApi(ipcRenderer), [props.api]);
  const refreshMs = props.refreshMs ?? REFRESH_MS;
  const [settings, setSettings] = React.useState<SeederSettings | null>(null);
  const [status, setStatus] = React.useState<SeederStatus | null>(null);
  const [pinned, setPinned] = React.useState<SeederPinnedStream[]>([]);
  const [limit, setLimit] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const reload = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = React.useCallback(async () => {
    try {
      const next = await api.getSettings();
      setSettings(next);
      setLimit((current) => (current === "" ? String(bytesToGb(next.maxBytes)) : current));
      setStatus(next.running ? await api.status() : null);
      setPinned(next.running && next.enabled ? await api.pinned() : []);
    } catch {
      // Not answering is shown as "not running" below.
      setStatus(null);
    }
  }, [api]);

  React.useEffect(() => {
    load();
    const timer = setInterval(load, refreshMs);
    return () => {
      clearInterval(timer);
      if (reload.current) clearTimeout(reload.current);
    };
  }, [load, refreshMs]);

  async function save(patch: SeederSettingsPatch) {
    setSaving(true);
    setError(null);
    try {
      const next = await api.setSettings(patch);
      setSettings(next);
      setLimit(String(bytesToGb(next.maxBytes)));
      setStatus(null);
      // The seeder restarts, so give it a moment before asking how it is.
      reload.current = setTimeout(load, 1000);
      // The side menu and the other pages show or hide the seeder's parts from this.
      window.dispatchEvent(new Event(SEEDER_SETTINGS_CHANGED));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function unpin(sdHash: string) {
    setError(null);
    try {
      await api.unpin(sdHash);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  // Off completely: only the way back is shown.
  const off = !!settings && (settings.disabled || settings.forcedOff);

  const gb = Number(limit);
  const limitValid = limit.trim() !== "" && Number.isFinite(gb) && gb >= MIN_GB && gb <= MAX_GB;
  const limitChanged = settings !== null && limitValid && gbToBytes(gb) !== settings.maxBytes;

  let statusLine: string;
  const oxide = !!settings && settings.engine === "oxide";
  if (!settings) statusLine = __("Loading...");
  else if (!settings.running) statusLine = settings.note || __("The seeder is not running.");
  else if (!status) statusLine = __("Starting...");
  else {
    const held = __("%count% blobs held, %size% of %limit% used.", {
      count: status.blobs,
      size: formatBytes(status.size_bytes),
      limit: formatBytes(status.limit_bytes),
    });
    if (!settings.enabled) statusLine = `${held} ${__("Not sharing with others.")}`;
    else if (status.dht && status.dht.connected)
      statusLine = `${held} ${__("Sharing. Found %nodes% nodes on the network.", { nodes: status.dht.nodes || 0 })}`;
    else statusLine = `${held} ${__("Sharing, still joining the network.")}`;
  }

  // Which of the two ports have been reached from outside. Only said once seeding is on and the seeder answers.
  let reachLine: string | null = null;
  if (settings && settings.enabled && settings.running && status && status.oxide) {
    const { giving, reach } = status.oxide;
    if (giving === "bridge") {
      reachLine = __("Sharing through a bridge, so no port needs to be open on your router.");
    } else if (giving === "mesh") {
      reachLine = __("Sharing with other LBRY Oxide nodes directly, so no port needs to be open on your router.");
    } else if (reach === "yes") {
      reachLine = __("Reachable from outside: other people can find you and download from you.");
    } else {
      reachLine = __("Still finding out how this computer can be reached.");
    }
  } else if (settings && settings.enabled && settings.running && status && status.reachability) {
    const { tcp, udp } = status.reachability;
    if (tcp.state === "reachable" && udp.state === "reachable") {
      reachLine = __("Reachable from outside: other people can find you and download from you.");
    } else if (tcp.state === "reachable") {
      reachLine = __("People have downloaded from you (TCP 3334), but nobody has reached UDP 4445 yet.");
    } else if (udp.state === "reachable") {
      reachLine = __(
        "People can find you (UDP 4445), but nobody has reached TCP 3334 to download yet. If this stays so, forward TCP 3334 on your router."
      );
    } else {
      reachLine = __(
        "Nobody from outside has reached you yet. That is normal at first. If it stays so, forward TCP 3334 and UDP 4445 on your router."
      );
    }
  }

  return (
    <>
      <div className="card__title-section">
        <h2 className="card__title">{__("Seeding")}</h2>
      </div>
      <Card
        isBodyList
        body={
          <>
            {!off && (
              <>
                <SettingsRow
                  title={__("Help seed LBRY content")}
                  subtitle={
                    oxide
                      ? __(
                          "Share the content you keep on this computer with other people. LBRY Oxide opens TCP port 3334 and UDP port 4445, asks your router to forward them, and tells the network this computer's address. When nobody can reach those ports it shares through a bridge run by someone else, who then sees your address and which content you hold."
                        )
                      : __(
                          "Share the content you keep on this computer with other people. This opens TCP port 3334 and UDP port 4445 and tells the network this computer's address. Other people can reach it only if those ports are forwarded on your router."
                        )
                  }
                  footer={
                    <>
                      <p className="help">{statusLine}</p>
                      {reachLine && <p className="help">{reachLine}</p>}
                    </>
                  }
                >
                  <Field
                    type="checkbox"
                    name="seeder_enabled"
                    checked={!!settings && settings.enabled}
                    disabled={!settings || saving}
                    onChange={() => settings && save({ enabled: !settings.enabled })}
                  />
                </SettingsRow>
                <SettingsRow
                  title={__("Seeding program")}
                  subtitle={__(
                    "Built in is the app's own seeder. LBRY Oxide is a separate program by another author that can share without an open port. Choosing it downloads version %version% (about 16 MB) from its GitHub releases, checks the download, and runs it in place of the built-in seeder. Both use the same stored content.",
                    { version: OXIDE_VERSION }
                  )}
                >
                  <Field
                    type="select"
                    name="seeder_engine"
                    value={settings ? settings.engine : "builtin"}
                    disabled={!settings || saving}
                    onChange={(e: any) => save({ engine: e.target.value })}
                  >
                    <option value="builtin">{__("Built in")}</option>
                    <option value="oxide">{__("LBRY Oxide")}</option>
                  </Field>
                </SettingsRow>
                <SettingsRow
                  title={__("Disk limit")}
                  multirow
                  subtitle={__(
                    "The most disk space the seeder may use for blobs, in GB. The oldest are removed first."
                  )}
                  footer={error ? <p className="help--error">{error}</p> : undefined}
                >
                  <Field
                    name="seeder_max_gb"
                    type="number"
                    min={MIN_GB}
                    max={MAX_GB}
                    step="any"
                    value={limit}
                    disabled={!settings || saving}
                    onChange={(e: any) => setLimit(e.target.value)}
                    inputButton={
                      <Action
                        button="primary"
                        label={__("Save")}
                        disabled={!limitChanged || saving}
                        onClick={() => save({ maxBytes: gbToBytes(gb) })}
                      />
                    }
                  />
                  {limit !== "" && !limitValid && (
                    <p className="help--error">
                      {__("Enter a limit between %min% and %max% GB.", { min: MIN_GB, max: MAX_GB })}
                    </p>
                  )}
                </SettingsRow>
                <SettingsRow
                  title={__("Kept available")}
                  multirow
                  subtitle={__(
                    'Content you chose to keep. It is stored here and never removed to make room, even when the disk limit is reached. Use "Keep available" on a video\'s page to add to it.'
                  )}
                >
                  {pinned.length === 0 ? (
                    <p className="help">{__("Nothing yet.")}</p>
                  ) : (
                    <ul className="ul--no-style">
                      {pinned.map((stream) => (
                        <li key={stream.sd_hash} className="section__actions">
                          <span title={stream.sd_hash}>
                            {stream.sd_hash.slice(0, 12)} ({__("%count% blobs", { count: stream.blobs })},{" "}
                            {formatBytes(stream.bytes)})
                          </span>
                          <Action button="link" label={__("Stop keeping")} onClick={() => unpin(stream.sd_hash)} />
                        </li>
                      ))}
                    </ul>
                  )}
                </SettingsRow>
              </>
            )}
            <SettingsRow
              title={__("Turn the seeder off")}
              subtitle={
                settings && settings.forcedOff
                  ? __(
                      "The seeder is turned off by the LBRY_NO_SEEDER environment variable. Start the app without it to use the seeder."
                    )
                  : __(
                      "Do not run the seeder at all. Nothing is stored or shared, and the Peers page and the Keep available button are hidden. Content you chose to keep stays on disk."
                    )
              }
            >
              <Field
                type="checkbox"
                name="seeder_disabled"
                checked={off}
                disabled={!settings || saving || settings.forcedOff}
                onChange={() => settings && save({ disabled: !settings.disabled })}
              />
            </SettingsRow>
          </>
        }
      />
    </>
  );
}
