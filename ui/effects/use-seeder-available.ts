// TEMPORARY: goes with electron/seeder, see bitcoinbrisbane/lbry-desktop#814.
import * as React from "react";
// @ts-expect-error - TS2792 - Cannot find module 'electron'.
import { ipcRenderer } from "electron";
import { seederApi, SeederApi } from "util/seeder";

// Fired on the window when the seeder's settings are changed, so the parts of the app that show it can look again.
export const SEEDER_SETTINGS_CHANGED = "seeder-settings-changed";

// Whether the app should show the seeder's pages and buttons: false until it is known, and when the seeder is turned
// off completely (a setting, or LBRY_NO_SEEDER). A seeder that is merely not running still counts: its pages say why.
export default function useSeederAvailable(api?: SeederApi): boolean {
  const seeder = React.useMemo(() => api || seederApi(ipcRenderer), [api]);
  const [available, setAvailable] = React.useState(false);

  React.useEffect(() => {
    let current = true;
    const look = () => {
      try {
        seeder
          .getSettings()
          .then((settings) => current && setAvailable(!settings.disabled && !settings.forcedOff))
          .catch(() => current && setAvailable(false));
      } catch {
        // No main process to ask (a web build, or a test): there is no seeder.
        setAvailable(false);
      }
    };
    look();
    window.addEventListener(SEEDER_SETTINGS_CHANGED, look);
    return () => {
      current = false;
      window.removeEventListener(SEEDER_SETTINGS_CHANGED, look);
    };
  }, [seeder]);

  return available;
}
