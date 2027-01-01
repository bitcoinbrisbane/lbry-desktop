// claims.ts needs lbryinc's blacklist selectors and content.ts its cost selectors; the whole of lbryinc pulls in the app.
jest.mock("lbryinc", () => ({
  ...jest.requireActual("../../../../extras/lbryinc/redux/selectors/blacklist"),
  ...jest.requireActual("../../../../extras/lbryinc/redux/selectors/cost_info"),
}));
// The homepages are built outside the app; the settings selectors only look codes up in them.
jest.mock("homepages", () => ({ en: {} }), { virtual: true });
jest.mock("lbry", () => ({
  __esModule: true,
  default: {
    getMediaType: (contentType?: string, fileName?: string) => {
      const byExtension: Record<string, string> = {
        mp4: "video",
        mp3: "audio",
        png: "image",
        stl: "3D-file",
        cbz: "comic-book",
      };
      const extension = fileName && fileName.split(".").pop();
      if (extension && byExtension[extension]) return byExtension[extension];
      return contentType ? contentType.split("/")[0] : "unknown";
    },
  },
}));

import * as RENDER_MODES from "constants/file_render_modes";
import * as S from "redux/selectors/content";

const URI = "lbry://video#abc123";
const claim = (extra: any = {}) => ({
  claim_id: "abc123",
  name: "video",
  txid: "tx1",
  nout: 0,
  value: { video: { duration: 200 }, source: { media_type: "video/mp4" } },
  ...extra,
});
const root = (content: any = {}, theClaim: any = claim(), extra: any = {}): any => ({
  content: { positions: {}, ...content },
  claims: {
    byId: theClaim ? { abc123: theClaim } : {},
    claimsByUri: theClaim ? { [URI]: "abc123" } : {},
    pendingById: {},
    abandoningById: {},
    myClaims: [],
    ...extra.claims,
  },
  settings: { clientSettings: {} },
  fileInfo: extra.fileInfo || {},
  wallet: extra.wallet || {},
  costInfo: extra.costInfo || {},
});

describe("content selectors", () => {
  describe("playing", () => {
    it("is playing the primary uri only", () => {
      const state = root({ primaryUri: URI });
      expect(S.makeSelectIsPlaying(URI)(state)).toBe(true);
      expect(S.makeSelectIsPlaying("lbry://other")(state)).toBe(false);
    });

    const floating = (playingUri: any, primaryUri: any, location: any = { pathname: "/", search: "" }) =>
      S.makeSelectIsPlayerFloating(location)(root({ playingUri, primaryUri }));

    it("does not float when nothing is playing, or when what plays is the page's own content", () => {
      expect(floating(null, URI)).toBe(false);
      expect(floating({ uri: URI }, URI)).toBe(false);
    });

    it("floats when what plays is not the page's content", () => {
      expect(floating({ uri: URI }, "lbry://other")).toBe(true);
      expect(floating({ uri: URI }, null)).toBe(true);
    });

    it("does not float a player embedded in the page it is on", () => {
      const playing = { uri: URI, source: "markdown", pathname: "/post" };
      expect(floating(playing, "lbry://post", { pathname: "/post", search: "" })).toBe(false);
      expect(floating(playing, "lbry://post", { pathname: "/elsewhere", search: "" })).toBe(true);
    });

    it("floats a player from a comment once the page leaves the discussion view", () => {
      const playing = { uri: URI, source: "comment", pathname: "/post" };
      expect(floating(playing, "lbry://post", { pathname: "/post", search: "?view=discussion" })).toBe(false);
      expect(floating(playing, "lbry://post", { pathname: "/post", search: "?view=about" })).toBe(true);
    });
  });

  describe("position and watched percentage", () => {
    const positions = (value: any) => ({ positions: { abc123: { "tx1:0": value } } });

    it("gives the saved position, or null when there is none or the claim is unknown", () => {
      expect(S.makeSelectContentPositionForUri(URI)(root(positions(42)))).toBe(42);
      expect(S.makeSelectContentPositionForUri(URI)(root())).toBeNull();
      expect(S.makeSelectContentPositionForUri(URI)(root(positions(42), null))).toBeNull();
    });

    it("gives the share of the duration watched", () => {
      expect(S.makeSelectContentWatchedPercentageForUri(URI)(root(positions(50)))).toBe(25);
      const audio = claim({ value: { audio: { duration: 100 } } });
      expect(S.makeSelectContentWatchedPercentageForUri(URI)(root(positions(50), audio))).toBe(50);
    });

    it("counts a cleared position as watched to the end", () => {
      expect(S.makeSelectContentWatchedPercentageForUri(URI)(root(positions(null)))).toBe(100);
    });

    it("is 0 for an unknown claim, one that is not media, and one never played", () => {
      expect(S.makeSelectContentWatchedPercentageForUri(URI)(root(positions(50), null))).toBe(0);
      expect(S.makeSelectContentWatchedPercentageForUri(URI)(root(positions(50), claim({ value: {} })))).toBe(0);
      expect(S.makeSelectContentWatchedPercentageForUri(URI)(root())).toBe(0);
    });

    it("is 0, not NaN or Infinity, when the claim has no duration or the position is missing", () => {
      const noDuration = claim({ value: { video: {} } });
      expect(S.makeSelectContentWatchedPercentageForUri(URI)(root(positions(50), noDuration))).toBe(0);
      const zeroDuration = claim({ value: { video: { duration: 0 } } });
      expect(S.makeSelectContentWatchedPercentageForUri(URI)(root(positions(50), zeroDuration))).toBe(0);
      expect(S.makeSelectContentWatchedPercentageForUri(URI)(root({ positions: { abc123: {} } }))).toBe(0);
    });
  });

  describe("history", () => {
    const history = Array.from({ length: 120 }, (_, i) => ({ uri: `lbry://v${i}`, lastViewed: i }));

    it("is empty before any is stored", () => {
      const state = root();
      expect(S.selectHistory(state)).toEqual([]);
      expect(S.selectHistoryPageCount(state)).toBe(0);
      expect(S.selectRecentHistory(state)).toEqual([]);
      expect(S.makeSelectHasVisitedUri(URI)(state)).toBe(false);
    });

    it("pages 50 at a time from page 0, and gives the 10 most recent", () => {
      const state = root({ history });
      expect(S.selectHistoryPageCount(state)).toBe(3);
      expect(S.makeSelectHistoryForPage(0)(state)).toHaveLength(50);
      expect(S.makeSelectHistoryForPage(2)(state).map((h: any) => h.uri)).toEqual(history.slice(100).map((h) => h.uri));
      expect(S.selectRecentHistory(state)).toHaveLength(10);
    });

    it("finds the entry for a uri and says whether it was visited", () => {
      const state = root({ history });
      expect(S.makeSelectHistoryForUri("lbry://v7")(state)).toEqual({ uri: "lbry://v7", lastViewed: 7 });
      expect(S.makeSelectHasVisitedUri("lbry://v7")(state)).toBe(true);
      expect(S.makeSelectHasVisitedUri("lbry://never")(state)).toBe(false);
    });
  });

  describe("render mode", () => {
    const mode = (mediaType: string | undefined, fileName?: string) => {
      const value = mediaType ? { source: { media_type: mediaType } } : {};
      const fileInfo = fileName ? { byOutpoint: { "tx1:0": { outpoint: "tx1:0", file_name: fileName } } } : {};
      return S.makeSelectFileRenderModeForUri(URI)(root({}, claim({ value }), { fileInfo }));
    };

    it.each([
      ["video/mp4", undefined, RENDER_MODES.VIDEO],
      ["video/x-matroska", undefined, RENDER_MODES.VIDEO],
      ["audio/mpeg", undefined, RENDER_MODES.AUDIO],
      ["audio/ogg", undefined, RENDER_MODES.VIDEO],
      ["image/png", undefined, RENDER_MODES.IMAGE],
      ["text/markdown", undefined, RENDER_MODES.MARKDOWN],
      ["application/octet-stream", "notes.md", RENDER_MODES.MARKDOWN],
      ["application/pdf", undefined, RENDER_MODES.PDF],
      ["text/html", undefined, RENDER_MODES.HTML],
      ["text/plain", undefined, RENDER_MODES.DOCUMENT],
      ["application/octet-stream", "report.docx", RENDER_MODES.DOCX],
      ["application/octet-stream", "part.stl", RENDER_MODES.CAD],
      ["application/x-cbz", undefined, RENDER_MODES.COMIC],
      ["application/zip", undefined, RENDER_MODES.DOWNLOAD],
      ["application/octet-stream", undefined, RENDER_MODES.APPLICATION],
      [undefined, undefined, RENDER_MODES.UNSUPPORTED],
    ])("%s %s renders as %s", (mediaType, fileName, expected) => {
      expect(mode(mediaType as any, fileName as any)).toBe(expected);
    });

    it("gives the file's extension without the dot", () => {
      const fileInfo = { byOutpoint: { "tx1:0": { outpoint: "tx1:0", file_name: "My.Clip.MP4" } } };
      expect(S.makeSelectFileExtensionForUri(URI)(root({}, claim(), { fileInfo }))).toBe("MP4");
      expect(S.makeSelectFileExtensionForUri(URI)(root())).toBeFalsy();
    });
  });

  describe("mature content and cost", () => {
    const mature = claim({ value: { tags: ["mature"] } });

    it("obscures the preview of a mature claim while mature content is off", () => {
      expect(S.selectShouldObscurePreviewForUri(root({}, mature), URI)).toBe(true);
      expect(S.selectShouldObscurePreviewForUri(root(), URI)).toBe(false);
      expect(S.makeSelectShouldObscurePreview(URI)(root({}, mature))).toBe(true);
    });

    const insufficient = (cost: number | undefined, balance: number, theClaim: any = claim()) =>
      S.selectInsufficientCreditsForUri(
        root({}, theClaim, { wallet: { balance }, costInfo: cost === undefined ? {} : { byUri: { [URI]: { cost } } } }),
        URI
      );

    it("says credits are short only for paid content of someone else's that costs more than the balance", () => {
      expect(insufficient(5, 2)).toBe(true);
      expect(insufficient(5, 5)).toBe(false);
      expect(insufficient(0, 0)).toBe(false);
      expect(insufficient(undefined, 0)).toBeFalsy();
      expect(insufficient(5, 2, claim({ is_my_output: true }))).toBe(false);
    });
  });
});
