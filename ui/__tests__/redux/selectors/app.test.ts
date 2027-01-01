/**
 * @jest-environment jsdom
 */
// claims.ts only needs lbryinc's blacklist selectors; loading the whole of lbryinc pulls in the app.
jest.mock("lbryinc", () => jest.requireActual("../../../../extras/lbryinc/redux/selectors/blacklist"));

import * as MODALS from "constants/modal_types";
import * as S from "redux/selectors/app";

const channel = (id: string, amount: string, extra: any = {}) => ({
  claim_id: id,
  name: `@${id}`,
  permanent_url: `lbry://@${id}#${id}`,
  amount: "1.0",
  meta: { effective_amount: amount, support_amount: "0.5" },
  ...extra,
});
// selectMyChannelClaims reads the claims through the global store, so the state has to be reachable there.
const root = (app: any, channels: any[] = []): any => {
  const state = {
    app,
    claims: {
      byId: Object.fromEntries(channels.map((c) => [c.claim_id, c])),
      claimsByUri: Object.fromEntries(channels.map((c) => [c.permanent_url, c.claim_id])),
      pendingById: {},
      myChannelClaims: channels.length ? channels.map((c) => c.claim_id) : undefined,
    },
  };
  (window as any).store = { getState: () => state };
  return state;
};

describe("app selectors", () => {
  afterEach(() => delete (window as any).store);

  describe("upgrade file", () => {
    it.each([
      ["darwin", "LBRY_v1.2.3.dmg"],
      ["linux", "LBRY_v1.2.3.deb"],
      ["win32", "LBRY_v1.2.3.exe"],
    ])("names the %s file after the remote version", (platform, name) => {
      expect(S.selectUpgradeFilename(root({ platform, remoteVersion: "v1.2.3" }))).toBe(name);
    });

    it("builds the Linux download link from the release tag, with the v dropped from the file name", () => {
      expect(S.selectUpdateUrl(root({ platform: "linux", remoteVersion: "v1.2.3" }))).toMatch(
        /\/releases\/download\/v1\.2\.3\/LBRY_1\.2\.3\.deb$/
      );
      expect(() => S.selectUpdateUrl(root({ platform: "linux" }))).not.toThrow();
    });

    it("throws for a platform it has no build for", () => {
      expect(() => S.selectUpgradeFilename(root({ platform: "freebsd" }))).toThrow("Unknown platform");
      expect(() => S.selectUpdateUrl(root({ platform: "freebsd" }))).toThrow("Unknown platform");
    });
  });

  it("gives the open modal with its props, or null when none is open", () => {
    expect(S.selectModal(root({}))).toBeNull();
    expect(S.selectModal(root({ modal: MODALS.UPGRADE, modalProps: { a: 1 } }))).toEqual({
      id: MODALS.UPGRADE,
      modalProps: { a: 1 },
    });
  });

  it("knows when one of the update modals is showing", () => {
    for (const modal of [MODALS.AUTO_UPDATE_DOWNLOADED, MODALS.UPGRADE, MODALS.DOWNLOADING]) {
      expect(S.selectIsUpdateModalDisplayed(root({ modal }))).toBe(true);
    }
    expect(S.selectIsUpdateModalDisplayed(root({ modal: "confirm" }))).toBe(false);
    expect(S.selectIsUpdateModalDisplayed(root({}))).toBe(false);
  });

  describe("active channel", () => {
    it("is nothing without an active channel id, or without any channels of mine", () => {
      expect(S.selectActiveChannelClaim(root({}, [channel("aaa111", "1")]))).toBeUndefined();
      expect(S.selectActiveChannelClaim(root({ activeChannel: "aaa111" }))).toBeUndefined();
      expect(S.selectActiveChannelStakedLevel(root({ activeChannel: "aaa111" }))).toBe(0);
    });

    it("is the claim with the active id", () => {
      const state = root({ activeChannel: "bbb222" }, [channel("aaa111", "9"), channel("bbb222", "1")]);
      expect(S.selectActiveChannelClaim(state).claim_id).toBe("bbb222");
    });

    it("falls back to my channel with the most staked when the active one is gone", () => {
      const channels = [channel("aaa111", "2"), channel("bbb222", "9"), channel("ccc333", "5", { meta: undefined })];
      const state = root({ activeChannel: "deleted" }, channels);
      expect(S.selectActiveChannelClaim(state).claim_id).toBe("bbb222");
    });

    it("gives the active channel's stake: its amount plus its supports", () => {
      const state = root({ activeChannel: "aaa111" }, [channel("aaa111", "2")]);
      expect(S.selectActiveChannelStakedLevel(state)).toBe(1.5);
    });
  });
});
