// claims.ts only needs lbryinc's blacklist selectors; loading the whole of lbryinc pulls in the app.
jest.mock("lbryinc", () => jest.requireActual("../../../../extras/lbryinc/redux/selectors/blacklist"));
// Only getMediaType is used, and it is a pure function; the rest of the daemon client is not needed.
jest.mock("lbry", () => {
  const byExtension: Record<string, string> = { mp4: "video", mp3: "audio", png: "image", md: "document" };
  return {
    __esModule: true,
    default: {
      getMediaType: (contentType?: string, fileName?: string) => {
        const extension = fileName && fileName.split(".").pop();
        if (extension && byExtension[extension]) return byExtension[extension];
        return contentType ? contentType.split("/")[0] : "unknown";
      },
    },
  };
});

import * as S from "redux/selectors/file_info";

const URI = "lbry://video#abc123";
const claim = {
  claim_id: "abc123",
  name: "video",
  txid: "tx1",
  nout: 0,
  value: { source: { media_type: "video/mp4" } },
};
const file = (id: string, extra: any = {}) => ({
  claim_id: id,
  claim_name: `name-${id}`,
  outpoint: `tx-${id}:0`,
  completed: true,
  written_bytes: 100,
  total_bytes: 100,
  added_on: 1,
  metadata: { title: `Title ${id}` },
  ...extra,
});
const byOutpoint = (...files: any[]) => Object.fromEntries(files.map((f) => [f.outpoint, f]));
const root = (fileInfo: any = {}, claims: any = {}): any => ({
  fileInfo,
  claims: {
    byId: { abc123: claim },
    claimsByUri: { [URI]: "abc123" },
    pendingById: {},
    abandoningById: {},
    myClaims: [],
    ...claims,
  },
});

describe("file_info selectors", () => {
  it("answer with empty values rather than throw before anything has loaded", () => {
    const state: any = {};
    expect(S.selectFileInfosByOutpoint(state)).toEqual({});
    expect(S.selectFileInfosDownloaded(state)).toEqual([]);
    expect(S.selectDownloadedUris(state)).toEqual([]);
    expect(S.selectDownloadUrlsCount(state)).toBe(0);
    expect(S.selectTotalDownloadProgress(state)).toBe(-1);
    expect(S.makeSelectFileInfoForUri(URI)(state)).toBeUndefined();
    expect(S.makeSelectSearchDownloadUrlsForPage("", 1)(state)).toEqual([]);
    expect(S.makeSelectSearchDownloadUrlsCount("")(state)).toBe(0);
  });

  describe("for one uri", () => {
    const info = file("abc123", {
      outpoint: "tx1:0",
      file_name: "clip.mp4",
      download_path: "/d/clip.mp4",
      streaming_url: "http://s",
    });

    it("finds the file by the claim's outpoint, and reads its fields", () => {
      const state = root({ byOutpoint: byOutpoint(info) });
      expect(S.makeSelectFileInfoForUri(URI)(state)).toBe(info);
      expect(S.makeSelectFileNameForUri(URI)(state)).toBe("clip.mp4");
      expect(S.makeSelectDownloadPathForUri(URI)(state)).toBe("/d/clip.mp4");
      expect(S.makeSelectStreamingUrlForUri(URI)(state)).toBe("http://s");
    });

    it("has nothing for a uri with no file, or an unknown uri", () => {
      expect(S.makeSelectFileInfoForUri(URI)(root())).toBeUndefined();
      expect(S.makeSelectFileInfoForUri("lbry://other#fff")(root({ byOutpoint: byOutpoint(info) }))).toBeUndefined();
      expect(S.makeSelectDownloadingForUri(URI)(root())).toBe(false);
      expect(S.makeSelectFilePartlyDownloaded(URI)(root())).toBe(false);
    });

    it("says whether it is downloading, loading or partly downloaded", () => {
      const state = root({
        byOutpoint: byOutpoint({ ...info, written_bytes: 0, blobs_completed: 2 }),
        downloadingByOutpoint: { "tx1:0": true },
        fetching: { "tx1:0": true },
      });
      expect(S.makeSelectDownloadingForUri(URI)(state)).toBe(true);
      expect(S.makeSelectLoadingForUri(URI)(state)).toBe(true);
      expect(S.makeSelectFilePartlyDownloaded(URI)(state)).toBe(true);
      expect(S.makeSelectLoadingForUri("lbry://other#fff")(state)).toBe(false);
    });

    it("takes the media type from the file name, else from the claim, and says if it can stream", () => {
      expect(
        S.makeSelectMediaTypeForUri(URI)(root({ byOutpoint: byOutpoint({ ...info, file_name: "song.mp3" }) }))
      ).toBe("audio");
      expect(S.makeSelectMediaTypeForUri(URI)(root())).toBe("video");
      expect(S.makeSelectUriIsStreamable(URI)(root())).toBe(true);
      const document = root({}, { byId: { abc123: { ...claim, value: { source: { media_type: "text/markdown" } } } } });
      expect(S.makeSelectUriIsStreamable(URI)(document)).toBe(false);
      expect(S.makeSelectMediaTypeForUri("lbry://other#fff")(root())).toBeUndefined();
    });
  });

  describe("downloads", () => {
    it("lists files that are complete or partly written, leaving out my own publishes and empty entries", () => {
      const state = root(
        {
          byOutpoint: {
            ...byOutpoint(
              file("done"),
              file("partial", { completed: false, written_bytes: 5 }),
              file("untouched", { completed: false, written_bytes: 0 }),
              file("mine")
            ),
            "gone:0": null,
          },
        },
        { byId: { mine: { claim_id: "mine", name: "mine" } }, myClaims: ["mine"] }
      );
      expect(S.selectFileInfosDownloaded(state).map((f: any) => f.claim_id)).toEqual(["done", "partial"]);
      expect(S.selectDownloadedUris(state)).toEqual(["lbry://name-done#done", "lbry://name-partial#partial"]);
      expect(S.selectDownloadUrlsCount(state)).toBe(2);
    });

    it("pages the downloads newest first, 20 to a page", () => {
      const files = Array.from({ length: 25 }, (_, i) => file(`f${i}`, { added_on: i }));
      const state = root({ byOutpoint: byOutpoint(...files) });
      const first = S.makeSelectSearchDownloadUrlsForPage("", 1)(state);
      expect(first).toHaveLength(20);
      expect(first[0]).toBe("lbry://name-f24");
      expect(S.makeSelectSearchDownloadUrlsForPage("", 2)(state)).toHaveLength(5);
      expect(S.makeSelectSearchDownloadUrlsCount("")(state)).toBe(25);
    });

    it("does not reorder the downloads list that other selectors read", () => {
      const state = root({ byOutpoint: byOutpoint(file("old", { added_on: 1 }), file("new", { added_on: 9 })) });
      const before = S.selectDownloadedUris(state).slice();
      S.makeSelectSearchDownloadUrlsForPage("", 1)(state);
      expect(S.selectFileInfosDownloaded(state).map((f: any) => f.claim_id)).toEqual(["old", "new"]);
      expect(S.selectDownloadedUris(state)).toEqual(before);
    });

    it("searches the title, channel name and claim name, ignoring case", () => {
      const state = root({
        byOutpoint: byOutpoint(
          file("a", { metadata: { title: "Cooking Pasta" } }),
          file("b", { channel_name: "@PastaChannel", metadata: {} }),
          file("c", { claim_name: "pasta-night", metadata: {} }),
          file("d")
        ),
      });
      expect(S.makeSelectSearchDownloadUrlsCount("pasta")(state)).toBe(3);
      expect(S.makeSelectSearchDownloadUrlsForPage("nothing-matches", 1)(state)).toEqual([]);
    });

    it("searches for text that is not a valid pattern as plain text, and copes with a file without metadata", () => {
      const state = root({
        byOutpoint: byOutpoint(file("a", { metadata: { title: "Part (1" } }), file("b", { metadata: undefined })),
      });
      expect(S.makeSelectSearchDownloadUrlsCount("(1")(state)).toBe(1);
      expect(S.makeSelectSearchDownloadUrlsCount("name-b")(state)).toBe(1);
    });
  });

  describe("download progress", () => {
    const progress = (...files: any[]) =>
      S.selectTotalDownloadProgress(
        root({
          byOutpoint: byOutpoint(...files),
          downloadingByOutpoint: Object.fromEntries(files.map((f) => [f.outpoint, true])),
        })
      );

    it("is -1 when nothing is downloading", () => {
      expect(progress()).toBe(-1);
    });

    it("is the average across the files being downloaded, from 0 to 1", () => {
      expect(progress(file("a", { written_bytes: 50 }), file("b", { written_bytes: 100 }))).toBe(0.75);
    });

    it("counts a download with no total yet as nothing written", () => {
      expect(progress(file("a", { written_bytes: 0, total_bytes: 0 }), file("b", { written_bytes: 100 }))).toBe(0.5);
    });

    it("skips an outpoint marked downloading that has no file yet", () => {
      const state = root({
        byOutpoint: byOutpoint(file("a")),
        downloadingByOutpoint: { "tx-a:0": true, "ghost:0": true },
      });
      expect(S.selectDownloadingFileInfos(state)).toHaveLength(1);
    });
  });

  it("is fetching while either the file list or my claims are being fetched", () => {
    expect(S.selectIsFetchingFileListDownloadedOrPublished(root({ isFetchingFileList: true }))).toBe(true);
    expect(S.selectIsFetchingFileListDownloadedOrPublished(root({}, { isFetchingClaimListMine: true }))).toBe(true);
    expect(S.selectIsFetchingFileListDownloadedOrPublished(root())).toBeFalsy();
  });
});
