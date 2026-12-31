// The homepages are built outside the app; the selectors only look codes up in them.
jest.mock("homepages", () => ({ en: {} }), { virtual: true });

import * as SETTINGS from "constants/settings";
import * as DAEMON_SETTINGS from "constants/daemon_settings";
import {
  makeSelectClientSetting,
  makeSelectSharedPreferencesForKey,
  selectAutoHostingLimit,
  selectClientSetting,
  selectClientSettings,
  selectFindingFFmpeg,
  selectHasWalletServerPrefs,
  selectLanguage,
  selectLoadedLanguages,
  selectSaveBlobs,
  selectThemePath,
  selectViewHostingLimit,
} from "redux/selectors/settings";

const root = (settings: any): any => ({ settings });
const client = (clientSettings: any, extra: any = {}) => root({ clientSettings, ...extra });

describe("settings selectors", () => {
  it("reads one client setting, by either form", () => {
    const state = client({ [SETTINGS.THEME]: "dark" });
    expect(selectClientSetting(state, SETTINGS.THEME)).toBe("dark");
    expect(makeSelectClientSetting(SETTINGS.THEME)(state)).toBe("dark");
    expect(makeSelectClientSetting("not_a_setting")(state)).toBeUndefined();
  });

  it("answers empty, not an error, before settings exist", () => {
    expect(selectClientSettings({} as any)).toEqual({});
    expect(selectClientSetting({} as any, SETTINGS.THEME)).toBeUndefined();
    expect(selectLoadedLanguages(root({}))).toEqual({});
    expect(selectFindingFFmpeg(root({}))).toBe(false);
  });

  describe("the theme in use", () => {
    const themed = (theme: any, automatic: boolean, isNight: boolean) =>
      client({ [SETTINGS.THEME]: theme, [SETTINGS.AUTOMATIC_DARK_MODE_ENABLED]: automatic }, { isNight });

    it("is the chosen theme, and light when none is chosen", () => {
      expect(selectThemePath(themed("dark", false, false))).toBe("dark");
      expect(selectThemePath(themed(undefined, false, false))).toBe("light");
    });

    it("is dark at night only when automatic dark mode is on", () => {
      expect(selectThemePath(themed("light", true, true))).toBe("dark");
      expect(selectThemePath(themed("light", true, false))).toBe("light");
      expect(selectThemePath(themed("light", false, true))).toBe("light");
    });
  });

  it("uses the chosen language", () => {
    expect(selectLanguage(client({ [SETTINGS.LANGUAGE]: "de" }))).toBe("de");
  });

  it("reads a shared preference, and whether wallet servers are set there", () => {
    const servers = [["hub.example", 50001]];
    const state = root({ sharedPreferences: { [DAEMON_SETTINGS.LBRYUM_SERVERS]: servers } });
    expect(makeSelectSharedPreferencesForKey(DAEMON_SETTINGS.LBRYUM_SERVERS)(state)).toBe(servers);
    expect(selectHasWalletServerPrefs(state)).toBe(true);
    expect(selectHasWalletServerPrefs(root({ sharedPreferences: { [DAEMON_SETTINGS.LBRYUM_SERVERS]: [] } }))).toBe(
      false
    );
    expect(selectHasWalletServerPrefs(root({ sharedPreferences: {} }))).toBe(false);
    expect(selectHasWalletServerPrefs(root({}))).toBe(false);
  });

  it("reads the daemon's hosting settings, with off and zero when unset", () => {
    const set = root({ daemonSettings: { save_blobs: true, network_storage_limit: 500, blob_storage_limit: 200 } });
    expect(selectSaveBlobs(set)).toBe(true);
    expect(selectAutoHostingLimit(set)).toBe(500);
    expect(selectViewHostingLimit(set)).toBe(200);
    const unset = root({ daemonSettings: {} });
    expect(selectSaveBlobs(unset)).toBe(false);
    expect(selectAutoHostingLimit(unset)).toBe(0);
    expect(selectViewHostingLimit(unset)).toBe(0);
  });
});
