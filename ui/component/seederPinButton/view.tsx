// TEMPORARY: goes with electron/seeder, see bitcoinbrisbane/lbry-desktop#814.
import * as React from "react";
// @ts-expect-error - TS2792 - Cannot find module 'electron'.
import { ipcRenderer } from "electron";
import * as ICONS from "constants/icons";
import Button from "component/button";
import { seederApi, SeederApi, SeederPinJob } from "util/seeder";

// The button is loosely typed.
const Action: any = Button;

const IDLE_MS = 10000;
const BUSY_MS = 2000;

type Props = {
  claim?: { value?: { source?: { sd_hash?: string } } } | null;
  // Tests pass their own.
  api?: SeederApi;
  idleMs?: number;
  busyMs?: number;
};

type View = { enabled: boolean; pinned: boolean; job: SeederPinJob | null };

// "Keep available": asks the seeder to fetch this stream's blobs and never evict them. Not shown when there is no
// seeder, or the claim has no stream to pin.
export default function SeederPinButton(props: Props) {
  const sdHash = props.claim && props.claim.value && props.claim.value.source && props.claim.value.source.sd_hash;
  const api = React.useMemo(() => props.api || seederApi(ipcRenderer), [props.api]);
  const [view, setView] = React.useState<View | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [working, setWorking] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!sdHash) return;
    try {
      const settings = await api.getSettings();
      if (!settings.running) return setView(null);
      const [pinned, jobs] = await Promise.all(
        settings.enabled ? [api.pinned(), api.pinJobs()] : [Promise.resolve([]), Promise.resolve([])]
      );
      setView({
        enabled: settings.enabled,
        pinned: pinned.some((stream) => stream.sd_hash === sdHash),
        job: jobs.find((job) => job.sd_hash === sdHash) || null,
      });
    } catch {
      setView(null);
    }
  }, [api, sdHash]);

  const busy = !!view && !!view.job && view.job.state === "running";
  const idleMs = props.idleMs ?? IDLE_MS;
  const busyMs = props.busyMs ?? BUSY_MS;
  React.useEffect(() => {
    load();
    const timer = setInterval(load, busy ? busyMs : idleMs);
    return () => clearInterval(timer);
  }, [load, busy, idleMs, busyMs]);

  if (!sdHash || !view) return null;

  async function toggle(unpin: boolean) {
    setWorking(true);
    setError(null);
    try {
      if (unpin) await api.unpin(sdHash as string);
      else await api.pin(sdHash as string);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  const common = { className: "button--file-action" };
  if (!view.enabled) {
    return (
      <Action
        {...common}
        icon={ICONS.PIN}
        label={__("Keep available")}
        title={__('Turn on "Help seed LBRY content" in Settings to keep content available')}
        disabled
      />
    );
  }
  if (view.job && view.job.state === "running") {
    return (
      <Action
        {...common}
        icon={ICONS.PIN}
        label={__("Keeping... %have%/%total%", { have: view.job.have, total: view.job.total })}
        title={__("Fetching this from other nodes")}
        disabled
      />
    );
  }
  const failure =
    error || (view.job && view.job.state === "failed" ? view.job.error || __("Could not keep this") : null);
  if (failure && !working) {
    return (
      <Action
        {...common}
        icon={ICONS.PIN}
        label={__("Try again to keep")}
        title={failure}
        onClick={() => toggle(false)}
      />
    );
  }
  if (view.pinned) {
    return (
      <Action
        {...common}
        icon={ICONS.PINNED}
        label={__("Kept available")}
        title={__("Stop keeping this available")}
        disabled={working}
        onClick={() => toggle(true)}
      />
    );
  }
  return (
    <Action
      {...common}
      icon={ICONS.PIN}
      label={__("Keep available")}
      title={__("Keep this on this computer and share it with others")}
      disabled={working}
      onClick={() => toggle(false)}
    />
  );
}
