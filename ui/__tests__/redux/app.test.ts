/**
 * @jest-environment jsdom
 */
import * as ACTIONS from "constants/action_types";
import reducer from "redux/reducers/app";

// The keys redux/selectors/app reads for these (selectDownloadComplete, selectIsUpgradeSkipped,
// selectUpgradeDownloadPath). That file cannot be loaded here: it pulls in most of the app.
const selectDownloadComplete = (state: any) => state.app.upgradeDownloadCompleted;
const selectIsUpgradeSkipped = (state: any) => state.app.isUpgradeSkipped;
const selectUpgradeDownloadPath = (state: any) => state.app.downloadPath;

const init = (): any => reducer(undefined, { type: "@@INIT" });
const act = (state: any, type: string, data: any = {}): any => reducer(state, { type, data });
const root = (app: any): any => ({ app });

describe("app reducer", () => {
  afterEach(() => {
    sessionStorage.clear();
    jest.restoreAllMocks();
  });

  it("returns the same state for an action it does not know", () => {
    const state = init();
    expect(reducer(state, { type: "SOMETHING_ELSE" })).toBe(state);
  });

  describe("scroll position across navigation", () => {
    const go = (state: any, name: string) =>
      reducer(state, { type: "@@router/LOCATION_CHANGE", payload: { action: name } });
    const scrollTo = (y: number) => Object.defineProperty(window, "scrollY", { value: y, configurable: true });

    it("remembers where the page was on the way forward, and starts the new page at the top", () => {
      scrollTo(340);
      const state = go(init(), "PUSH");
      expect(state.scrollHistory).toEqual([0, 340]);
      expect(state.currentScroll).toBe(0);
    });

    it("returns to the remembered position on the way back", () => {
      scrollTo(340);
      let state = go(init(), "PUSH");
      scrollTo(90);
      state = go(state, "PUSH");
      state = go(state, "POP");
      expect(state.currentScroll).toBe(90);
      state = go(state, "POP");
      expect(state.currentScroll).toBe(340);
      expect(state.scrollHistory).toEqual([0]);
    });

    it("leaves both alone on a replace, and does not change the previous state", () => {
      scrollTo(340);
      const pushed = go(init(), "PUSH");
      const history = pushed.scrollHistory.slice();
      const replaced = go(pushed, "REPLACE");
      expect(replaced.scrollHistory).toEqual(history);
      expect(replaced.currentScroll).toBe(pushed.currentScroll);
      go(pushed, "POP");
      expect(pushed.scrollHistory).toEqual(history);
    });
  });

  describe("modals", () => {
    it("shows a modal with its props, and hides it", () => {
      const shown = act(init(), ACTIONS.SHOW_MODAL, { id: "confirm", modalProps: { uri: "lbry://a" } });
      expect(shown).toMatchObject({ modal: "confirm", modalProps: { uri: "lbry://a" } });
      expect(act(shown, ACTIONS.HIDE_MODAL)).toMatchObject({ modal: null, modalProps: null });
    });

    it("closes the modal on navigation and when a purchase fails", () => {
      const shown = act(init(), ACTIONS.SHOW_MODAL, { id: "confirm", modalProps: {} });
      expect(act(shown, ACTIONS.HISTORY_NAVIGATE).modal).toBeUndefined();
      expect(act(shown, ACTIONS.PURCHASE_URI_FAILED).modal).toBeNull();
    });

    it("holds modals back while media plays, and allows them again on pause or when playback ends", () => {
      const playing = act(init(), ACTIONS.MEDIA_PLAY);
      expect(playing.modalsAllowed).toBe(false);
      expect(act(playing, ACTIONS.MEDIA_PAUSE).modalsAllowed).toBe(true);
      expect(act(playing, ACTIONS.SET_PLAYING_URI, { uri: null }).modalsAllowed).toBe(true);
    });

    it("is not changed by a new uri starting to play", () => {
      const playing = act(init(), ACTIONS.MEDIA_PLAY);
      expect(act(playing, ACTIONS.SET_PLAYING_URI, { uri: "lbry://a" })).toBe(playing);
    });
  });

  describe("upgrades", () => {
    it("records an available upgrade and its version", () => {
      expect(
        act(init(), ACTIONS.CHECK_UPGRADE_SUCCESS, { upgradeAvailable: true, remoteVersion: "1.2.0" })
      ).toMatchObject({ isUpgradeAvailable: true, remoteVersion: "1.2.0" });
    });

    it("follows a download from start through progress to complete, with its path", () => {
      let state = act(init(), ACTIONS.UPGRADE_DOWNLOAD_STARTED);
      expect(state.upgradeDownloading).toBe(true);
      state = act(state, ACTIONS.UPGRADE_DOWNLOAD_PROGRESSED, { percent: 40 });
      expect(state.downloadProgress).toBe(40);
      state = act(state, ACTIONS.UPGRADE_DOWNLOAD_COMPLETED, { path: "/tmp/lbry.deb" });
      expect(state.upgradeDownloading).toBe(false);
      expect(selectDownloadComplete(root(state))).toBe(true);
      expect(selectUpgradeDownloadPath(root(state))).toBe("/tmp/lbry.deb");
    });

    it("is no longer complete after the upgrade is cancelled", () => {
      const done = act(init(), ACTIONS.UPGRADE_DOWNLOAD_COMPLETED, { path: "/tmp/lbry.deb" });
      const cancelled = act(done, ACTIONS.UPGRADE_CANCELLED);
      expect(selectDownloadComplete(root(cancelled))).toBe(false);
      expect(cancelled).toMatchObject({ downloadProgress: null, modal: null });
    });

    it("remembers a skipped upgrade for the session", () => {
      const state = act(init(), ACTIONS.SKIP_UPGRADE);
      expect(selectIsUpgradeSkipped(root(state))).toBe(true);
      expect(sessionStorage.getItem("upgradeSkipped")).toBe("true");
    });

    it("tracks an install starting and failing", () => {
      const started = act(init(), ACTIONS.UPGRADE_INIT_INSTALL);
      expect(started).toMatchObject({ upgradeInitialized: true, upgradeFailedInstallation: false });
      expect(act(started, ACTIONS.UPGRADE_INSTALL_ERROR)).toMatchObject({
        upgradeInitialized: false,
        upgradeFailedInstallation: true,
      });
    });

    it("sets and clears the timer that checks for upgrades", () => {
      const set = act(init(), ACTIONS.CHECK_UPGRADE_SUBSCRIBE, { checkUpgradeTimer: 7 });
      expect(set.checkUpgradeTimer).toBe(7);
      expect(act(set, ACTIONS.CLEAR_UPGRADE_TIMER).checkUpgradeTimer).toBeUndefined();
    });
  });

  describe("automatic updates", () => {
    it("is downloading, then downloaded", () => {
      const downloading = act(init(), ACTIONS.AUTO_UPDATE_DOWNLOADING);
      expect(downloading).toMatchObject({ autoUpdateDownloading: true, autoUpdateDownloaded: false });
      expect(act(downloading, ACTIONS.AUTO_UPDATE_DOWNLOADED)).toMatchObject({
        autoUpdateDownloading: false,
        autoUpdateDownloaded: true,
        autoUpdateFailed: false,
      });
    });

    it("records a failure, which the next download or a reset clears", () => {
      const failed = act(act(init(), ACTIONS.AUTO_UPDATE_DOWNLOADING), ACTIONS.AUTO_UPDATE_FAILED);
      expect(failed).toMatchObject({ autoUpdateFailed: true, autoUpdateDownloading: false });
      expect(act(failed, ACTIONS.AUTO_UPDATE_DOWNLOADING).autoUpdateFailed).toBe(false);
      expect(act(failed, ACTIONS.AUTO_UPDATE_RESET)).toMatchObject({
        autoUpdateFailed: false,
        autoUpdateDownloading: false,
        autoUpdateDownloaded: false,
      });
    });

    it("remembers that the update was declined", () => {
      expect(act(init(), ACTIONS.AUTO_UPDATE_DECLINED).autoUpdateDeclined).toBe(true);
    });
  });

  describe("the download badge", () => {
    it("counts finished downloads while the window is in the background", () => {
      jest.spyOn(document, "hasFocus").mockReturnValue(false);
      const state = act(act(init(), ACTIONS.DOWNLOADING_COMPLETED), ACTIONS.DOWNLOADING_COMPLETED);
      expect(state.badgeNumber).toBe(2);
    });

    it("does not count while the window has focus", () => {
      jest.spyOn(document, "hasFocus").mockReturnValue(true);
      expect(act(init(), ACTIONS.DOWNLOADING_COMPLETED).badgeNumber).toBe(0);
    });

    it("is cleared when the window gets focus", () => {
      jest.spyOn(document, "hasFocus").mockReturnValue(false);
      const state = act(init(), ACTIONS.DOWNLOADING_COMPLETED);
      expect(act(state, ACTIONS.WINDOW_FOCUSED).badgeNumber).toBe(0);
    });
  });

  it("tracks the daemon being ready and whether its version matches", () => {
    expect(init()).toMatchObject({ daemonReady: false, daemonVersionMatched: null });
    expect(act(init(), ACTIONS.DAEMON_READY).daemonReady).toBe(true);
    expect(act(init(), ACTIONS.DAEMON_VERSION_MATCH).daemonVersionMatched).toBe(true);
    expect(act(init(), ACTIONS.DAEMON_VERSION_MISMATCH).daemonVersionMatched).toBe(false);
  });

  it("stores simple values as given", () => {
    expect(act(init(), ACTIONS.VOLUME_CHANGED, { volume: 0.3 }).volume).toBe(0.3);
    expect(act(init(), ACTIONS.VOLUME_MUTED, { muted: true }).muted).toBe(true);
    expect(act(init(), ACTIONS.UPDATE_VERSION, { version: "1.1.0" }).version).toBe("1.1.0");
    expect(act(init(), ACTIONS.CHANGE_MODALS_ALLOWED, { modalsAllowed: false }).modalsAllowed).toBe(false);
    expect(act(init(), ACTIONS.SET_ACTIVE_CHANNEL, { claimId: "c1" }).activeChannel).toBe("c1");
    expect(act(init(), ACTIONS.SET_INCOGNITO, { enabled: true }).incognito).toBe(true);
    expect(act(init(), ACTIONS.DISK_SPACE, { free: 5 }).diskSpace).toEqual({ free: 5 });
    expect(act(init(), ACTIONS.PASSWORD_SAVED, true).isPasswordSaved).toBe(true);
    expect(act(init(), ACTIONS.SET_WELCOME_VERSION, 2).welcomeVersion).toBe(2);
    expect(act(init(), ACTIONS.SET_ALLOW_ANALYTICS, true).allowAnalytics).toBe(true);
    expect(act(init(), ACTIONS.SET_HAS_NAVIGATED, true).hasNavigated).toBe(true);
    expect(act(init(), ACTIONS.ADD_COMMENT).hasClickedComment).toBe(true);
  });

  it("flips its toggles each time", () => {
    for (const [type, key] of [
      [ACTIONS.TOGGLE_SEARCH_EXPANDED, "searchOptionsExpanded"],
      [ACTIONS.TOGGLE_YOUTUBE_SYNC_INTEREST, "interestedInYoutubeSync"],
      [ACTIONS.TOGGLE_SPLASH_ANIMATION, "splashAnimationEnabled"],
    ]) {
      const start = init();
      const once = act(start, type);
      expect(once[key]).toBe(!start[key]);
      expect(act(once, type)[key]).toBe(start[key]);
    }
  });

  describe("SYNC_STATE_POPULATE", () => {
    it("takes the synced analytics choice, including off", () => {
      const on = act(init(), ACTIONS.SET_ALLOW_ANALYTICS, true);
      expect(act(on, ACTIONS.SYNC_STATE_POPULATE, { allowAnalytics: false }).allowAnalytics).toBe(false);
    });

    it("keeps the local choice when the sync does not carry one", () => {
      const on = act(init(), ACTIONS.SET_ALLOW_ANALYTICS, true);
      expect(act(on, ACTIONS.SYNC_STATE_POPULATE, {}).allowAnalytics).toBe(true);
    });
  });
});
