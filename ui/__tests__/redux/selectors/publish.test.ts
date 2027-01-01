// claims.ts only needs lbryinc's blacklist selectors; loading the whole of lbryinc pulls in the app.
jest.mock("lbryinc", () => jest.requireActual("../../../../extras/lbryinc/redux/selectors/blacklist"));

import * as S from "redux/selectors/publish";

const ID = "abc123abc123abc123abc123abc123abc123abc1";
const claim = (name: string, id: string, extra: any = {}) => ({
  claim_id: id,
  name,
  permanent_url: `lbry://${name}#${id}`,
  timestamp: 1,
  ...extra,
});
const root = (publish: any, claims: any = {}, language: any = undefined): any => ({
  publish,
  settings: { clientSettings: { language } },
  claims: { byId: {}, claimsByUri: {}, pendingById: {}, abandoningById: {}, resolvingUris: [], ...claims },
});

describe("publish selectors", () => {
  describe("still editing", () => {
    const editing = (uri: any, editingURI: any) => S.selectIsStillEditing(root({ uri, editingURI }));

    it("is not editing without both a uri and the uri being edited", () => {
      expect(editing(undefined, undefined)).toBe(false);
      expect(editing("lbry://video", undefined)).toBe(false);
      expect(editing(undefined, `lbry://video#${ID}`)).toBe(false);
    });

    it("is still editing while the name is the one that was opened for edit", () => {
      expect(editing("lbry://video", `lbry://video#${ID}`)).toBe(true);
      expect(editing("lbry://other", `lbry://video#${ID}`)).toBe(false);
    });

    it("compares the stream name when a channel is part of either uri", () => {
      expect(editing("lbry://@chan/video", `lbry://video#${ID}`)).toBe(true);
      expect(editing("lbry://video", `lbry://@chan/video#${ID}`)).toBe(true);
      expect(editing("lbry://@chan/other", `lbry://@chan/video#${ID}`)).toBe(false);
    });
  });

  describe("form values", () => {
    const language = (publish: any, setting?: string) => S.selectPublishFormValues(root(publish, {}, setting)).language;

    it("uses the form's first language, then the app's language, then English", () => {
      expect(language({ languages: ["fr", "de"] }, "es")).toBe("fr");
      expect(language({ languages: [] }, "es")).toBe("es");
      expect(language({}, undefined)).toBe("en");
    });

    it("passes the other form values through without the languages list", () => {
      const values = S.selectPublishFormValues(root({ name: "video", bid: 1, languages: ["fr"] }));
      expect(values).toEqual({ name: "video", bid: 1, language: "fr" });
    });

    it("reads one form value", () => {
      expect(S.makeSelectPublishFormValue("bid")(root({ bid: 0.5 }))).toBe(0.5);
    });
  });

  describe("my claim for the uri", () => {
    const mine = claim("video", ID);
    const claims = { byId: { [ID]: mine }, myClaims: [ID] };

    it("is the claim being edited while still editing", () => {
      const state = root({ uri: "lbry://video", editingURI: `lbry://video#${ID}` }, claims);
      expect(S.selectMyClaimForUri(state)).toBe(mine);
    });

    it("otherwise is a claim of mine with that name, if I have one", () => {
      expect(S.selectMyClaimForUri(root({ uri: "lbry://video" }, claims))).toBe(mine);
      expect(S.selectMyClaimForUri(root({ uri: "lbry://unused" }, claims))).toBeUndefined();
    });
  });

  it("is resolving while the uri, or the short uri of a name under a channel, is being resolved", () => {
    const resolving = (publish: any, resolvingUris: string[]) =>
      S.selectIsResolvingPublishUris(root(publish, { resolvingUris }));
    expect(resolving({}, ["lbry://video"])).toBe(false);
    expect(resolving({ uri: "lbry://video" }, ["lbry://video"])).toBe(true);
    expect(resolving({ uri: "lbry://video" }, [])).toBeFalsy();
    expect(resolving({ uri: "lbry://@chan", name: "video" }, ["lbry://video"])).toBe(true);
  });

  describe("take over amount", () => {
    const WINNER = "fff999fff999fff999fff999fff999fff999fff9";
    const winner = claim("video", WINNER, { amount: "3.0", meta: { effective_amount: "12.5" } });
    const withWinner = (extra: any = {}) => ({
      byId: { [WINNER]: winner, ...extra.byId },
      claimsByUri: { "lbry://video": WINNER },
      myClaims: extra.myClaims || [],
    });

    it("is null without a name, or when nobody holds the name", () => {
      expect(S.selectTakeOverAmount(root({ uri: "lbry://video" }, withWinner()))).toBeNull();
      expect(S.selectTakeOverAmount(root({ name: "free", uri: "lbry://free" }))).toBeNull();
    });

    it("is the winning claim's effective amount when the name is someone else's", () => {
      expect(S.selectTakeOverAmount(root({ name: "video", uri: "lbry://video" }, withWinner()))).toBe("12.5");
    });

    it("is still the winning claim's amount when I hold a claim with that name", () => {
      const mine = claim("video", ID);
      const state = root({ name: "video", uri: "lbry://video" }, withWinner({ byId: { [ID]: mine }, myClaims: [ID] }));
      expect(S.selectTakeOverAmount(state)).toBe("12.5");
    });
  });
});
