/**
 * @jest-environment jsdom
 */
// claims.ts only needs lbryinc's blacklist selectors; loading the whole of lbryinc pulls in the app.
jest.mock("lbryinc", () => jest.requireActual("../../../../extras/lbryinc/redux/selectors/blacklist"));

import * as S from "redux/selectors/claims";

const id = (letter: string) => letter.repeat(40);
const claim = (name: string, letter: string, extra: any = {}) => ({
  claim_id: id(letter),
  name,
  canonical_url: `lbry://${name}#${letter}`,
  permanent_url: `lbry://${name}#${id(letter)}`,
  short_url: `lbry://${name}#${letter}`,
  txid: `tx-${letter}`,
  nout: 0,
  timestamp: 1,
  height: 10,
  value_type: "stream",
  value: { title: `Title of ${name}`, source: { media_type: "video/mp4" } },
  ...extra,
});
const root = (claims: any[] = [], extra: any = {}, wallet: any = {}): any => {
  const state = {
    claims: {
      byId: Object.fromEntries(claims.map((c) => [c.claim_id, c])),
      claimsByUri: Object.fromEntries(
        claims.flatMap((c) => [c.permanent_url, c.canonical_url].map((u) => [u, c.claim_id]))
      ),
      pendingById: {},
      abandoningById: {},
      ...extra,
    },
    wallet,
  };
  // selectMyChannelClaims reads the claims through the global store.
  (window as any).store = { getState: () => state };
  return state;
};

describe("claims selectors", () => {
  afterEach(() => delete (window as any).store);

  it("answer with empty values rather than throw before any claims are stored", () => {
    const state: any = {};
    expect(S.selectClaimsById(state)).toEqual({});
    expect(S.selectClaimsByUri(state)).toEqual({});
    expect(S.selectPendingIds(state)).toEqual([]);
    expect(S.selectPendingClaims(state)).toEqual([]);
    expect(S.selectMyClaims(state)).toEqual([]);
    expect(S.selectMyClaimsPage(state)).toEqual([]);
    expect(S.selectResolvingUris(state)).toEqual([]);
    expect(S.selectFetchingClaimSearch(state)).toBe(false);
    expect(S.selectHasChannels(state)).toBe(false);
    expect(S.makeSelectClaimErrorCensor("lbry://x")(state)).toBeUndefined();
    expect(S.selectClaimForUri(state, "lbry://x")).toBeUndefined();
  });

  describe("claims by id and by uri", () => {
    it("lays pending claims over the stored ones without writing them into the store", () => {
      const stored = claim("video", "a");
      const pending = { ...stored, value: { title: "Edited" } };
      const state = root([stored], { pendingById: { [stored.claim_id]: pending, [id("b")]: claim("new", "b") } });
      const byIdBefore = { ...state.claims.byId };
      const merged = S.selectClaimsById(state);
      expect(merged[stored.claim_id]).toBe(pending);
      expect(Object.keys(merged)).toEqual([id("a"), id("b")]);
      expect(state.claims.byId).toEqual(byIdBefore);
      expect(state.claims.byId[id("b")]).toBeUndefined();
    });

    it("keeps a uri that resolved to nothing as null, apart from one never resolved", () => {
      const video = claim("video", "a");
      const state = root([video], { claimsByUri: { [video.permanent_url]: video.claim_id, "lbry://gone": null } });
      const byUri = S.selectClaimsByUri(state);
      expect(byUri[video.permanent_url]).toBe(video);
      expect(byUri["lbry://gone"]).toBeNull();
      expect("lbry://never" in byUri).toBe(false);
      expect(S.selectClaimForUri(state, "lbry://gone")).toBeNull();
      expect(S.selectClaimForUri(state, "lbry://never")).toBeUndefined();
      expect(S.makeSelectClaimForUri("lbry://gone")(state)).toBeNull();
      expect(S.makeSelectClaimForUri("lbry://never")(state)).toBeUndefined();
    });

    it("gives nothing for text that is not a uri", () => {
      expect(S.selectClaimForUri(root([claim("video", "a")]), "lbry://a b?c")).toBeUndefined();
    });

    it("gives the reposted claim for a repost, marked with the repost's uri, channel and bid", () => {
      const original = claim("original", "a");
      const repost = claim("repost", "b", {
        reposted_claim: original,
        signing_channel: { canonical_url: "lbry://@reposter#c" },
        meta: { effective_amount: "7" },
      });
      const state = root([original, repost]);
      for (const found of [
        S.selectClaimForUri(state, repost.permanent_url),
        S.makeSelectClaimForUri(repost.permanent_url)(state),
      ]) {
        expect(found).toMatchObject({
          claim_id: original.claim_id,
          repost_url: repost.permanent_url,
          repost_channel_url: "lbry://@reposter#c",
          repost_bid_amount: "7",
        });
      }
      expect(S.selectClaimForUri(state, repost.permanent_url, false)).toBe(repost);
      expect(S.makeSelectClaimForUri(repost.permanent_url, false)(state)).toBe(repost);
    });

    it("finds a claim by id, a claim id by uri, and whether it is pending", () => {
      const video = claim("video", "a");
      const state = root([video], { pendingById: { [video.claim_id]: video } });
      expect(S.selectClaimWithId(state, video.claim_id)).toBe(video);
      expect(S.makeSelectClaimForClaimId(video.claim_id)(state)).toBe(video);
      expect(S.selectClaimIdForUri(state, video.permanent_url)).toBe(video.claim_id);
      expect(S.makeSelectClaimIsPending(video.permanent_url)(state)).toBe(true);
      expect(S.makeSelectClaimIdIsPending(video.claim_id)(state)).toBe(true);
      expect(S.makeSelectClaimIsPending("lbry://other")(state)).toBe(false);
    });
  });

  describe("my claims", () => {
    const video = claim("video", "a", { timestamp: 300 });
    const post = claim("post", "b", { timestamp: 100 });
    const channel = claim("@chan", "c", { value_type: "channel", timestamp: 200 });
    const mine = (extra: any = {}) =>
      root([video, post, channel], {
        myClaims: [video.claim_id, post.claim_id, channel.claim_id, "unknown"],
        ...extra,
      });

    it("lists my claims that are loaded, leaving out ones being abandoned", () => {
      expect(S.selectMyClaims(mine()).map((c: any) => c.name)).toEqual(["video", "post", "@chan"]);
      const abandoning = mine({ abandoningById: { [post.claim_id]: true } });
      expect(S.selectMyClaims(abandoning).map((c: any) => c.name)).toEqual(["video", "@chan"]);
      expect(S.makeSelectAbandoningClaimById(post.claim_id)(abandoning)).toBe(true);
      expect(S.makeSelectIsAbandoningClaimForUri(post.permanent_url)(abandoning)).toBe(true);
      expect(S.makeSelectIsAbandoningClaimForUri(video.permanent_url)(abandoning)).toBe(false);
    });

    it("lists my streams oldest first, and their urls newest first", () => {
      const state = mine();
      expect(S.selectMyClaimsWithoutChannels(state).map((c: any) => c.name)).toEqual(["post", "video"]);
      expect(S.selectMyClaimUrisWithoutChannels(state)).toEqual([video.canonical_url, post.canonical_url]);
      expect(S.selectMyStreamUrlsCount(state)).toBe(2);
      expect(S.makeSelectMyStreamUrlsForPage(1)(state)).toEqual([video.canonical_url, post.canonical_url]);
      expect(S.makeSelectMyStreamUrlsForPage(2)(state)).toEqual([]);
    });

    it("does not reorder my streams by asking for their urls", () => {
      const state = mine();
      const before = S.selectMyClaimsWithoutChannels(state).map((c: any) => c.name);
      S.selectMyClaimUrisWithoutChannels(state);
      expect(S.selectMyClaimsWithoutChannels(state).map((c: any) => c.name)).toEqual(before);
    });

    it("puts a stream that is not in a block yet first among the urls", () => {
      const fresh = claim("fresh", "d", { height: 0, timestamp: 0 });
      const state = root([video, post, fresh], { myClaims: [video.claim_id, post.claim_id, fresh.claim_id] });
      expect(S.selectMyClaimUrisWithoutChannels(state)[0]).toBe(fresh.canonical_url);
    });

    it("gives my claims' outpoints", () => {
      expect(S.selectMyClaimsOutpoints(mine())).toEqual(["tx-a:0", "tx-b:0", "tx-c:0"]);
      expect(S.selectAllMyClaimsByOutpoint(mine())).toEqual(new Set(["tx-a:0", "tx-b:0", "tx-c:0"]));
      expect(S.selectAllMyClaimsByOutpoint(root())).toEqual(new Set());
    });

    it("says a claim is mine when it is my output, or its id is among my claims and not being abandoned", () => {
      const theirs = claim("theirs", "d");
      const flagged = claim("flagged", "e", { is_my_output: true });
      const state = root([video, theirs, flagged], { myClaims: [video.claim_id] });
      expect(S.selectClaimIsMineForUri(state, video.permanent_url)).toBe(true);
      expect(S.selectClaimIsMineForUri(state, flagged.permanent_url)).toBe(true);
      expect(S.selectClaimIsMineForUri(state, theirs.permanent_url)).toBe(false);
      expect(S.selectClaimIsMineForUri(state, "not a uri ?")).toBe(false);
      expect(S.makeSelectClaimIsMine(video.permanent_url)(state)).toBe(true);
      expect(S.makeSelectClaimIsMine(theirs.permanent_url)(state)).toBeFalsy();
      const abandoning = root([video], { myClaims: [video.claim_id], abandoningById: { [video.claim_id]: true } });
      expect(S.selectClaimIsMineForUri(abandoning, video.permanent_url)).toBe(false);
    });

    it("reads the page number of my claims from where the reducer keeps it", () => {
      expect(S.selectMyClaimsPageNumber(root())).toBe(1);
      expect(S.selectMyClaimsPageNumber(root([], { myClaimsPageNumber: 3 }))).toBe(3);
      expect(S.selectMyClaimsPageItemCount(root([], { myClaimsPageTotalResults: 42 }))).toBe(42);
    });

    describe("channels", () => {
      it("is undefined before my channels are fetched and null when I have none", () => {
        expect(S.selectMyChannelClaims(root())).toBeUndefined();
        expect(S.selectMyChannelClaims(root([], { myChannelClaims: null }))).toBeNull();
        expect(S.selectMyChannelUrls(root())).toBeUndefined();
        expect(S.selectHasChannels(root([], { myChannelClaims: [] }))).toBe(false);
      });

      it("lists my channels that are loaded, with their urls, and finds one by name", () => {
        const state = root([channel], { myChannelClaims: [channel.claim_id, "unknown"] });
        expect(S.selectMyChannelClaims(state)).toEqual([channel]);
        expect(S.selectMyChannelUrls(state)).toEqual([channel.canonical_url]);
        expect(S.selectHasChannels(state)).toBe(true);
        expect(S.makeSelectMyChannelPermUrlForName("@chan")(state)).toBe(channel.permanent_url);
        expect(S.makeSelectMyChannelPermUrlForName("@other")(state)).toBeNull();
      });
    });
  });

  describe("purchases", () => {
    const bought = claim("bought", "a", { purchase_receipt: { txid: "t" } });
    const other = claim("other", "b", { value: { title: "Cooking" } });

    it("is undefined before purchases are fetched", () => {
      expect(S.makeSelectMyPurchasesForPage()(root())).toBeUndefined();
    });

    it("lists each purchase once when there is no search", () => {
      const state = root([bought], { myPurchases: ["lbry://a", "lbry://b", "lbry://a"] });
      expect(S.makeSelectMyPurchasesForPage("", 1)(state)).toEqual(["lbry://a", "lbry://b"]);
    });

    it("searches purchases by title and name, skipping ones whose claim is gone", () => {
      const state = root([bought, other], {
        myPurchases: [bought.canonical_url, other.canonical_url, "lbry://abandoned"],
      });
      expect(S.makeSelectMyPurchasesForPage("cook", 1)(state)).toEqual([other.canonical_url]);
      expect(S.makeSelectMyPurchasesForPage("bought", 1)(state)).toEqual([bought.canonical_url]);
      expect(S.makeSelectMyPurchasesForPage("nothing", 1)(state)).toEqual([]);
      expect(S.makeSelectMyPurchasesForPage("(", 1)(state)).toEqual([]);
    });

    it("says a claim was purchased when it carries a receipt", () => {
      const state = root([bought, other]);
      expect(S.makeSelectClaimWasPurchased(bought.permanent_url)(state)).toBe(true);
      expect(S.makeSelectClaimWasPurchased(other.permanent_url)(state)).toBe(false);
    });
  });

  describe("a channel's claims", () => {
    const CHANNEL = "lbry://@chan#c";
    const one = claim("one", "a");
    const state = root([one], {
      paginatedClaimsByChannel: { [CHANNEL]: { 1: [one.claim_id], itemCount: 8, pageCount: 2 } },
      channelClaimCounts: { [CHANNEL]: 25 },
      fetchingChannelClaims: { [CHANNEL]: 2 },
    });

    it("gives the claims on a page, page 1 by default, and undefined for a page not fetched", () => {
      expect(S.makeSelectClaimsInChannelForPage(CHANNEL)(state)).toEqual([one]);
      expect(S.makeSelectClaimsInChannelForPage(CHANNEL, 2)(state)).toBeUndefined();
      expect(S.makeSelectClaimsInChannelForPage("lbry://@other#d")(state)).toBeUndefined();
    });

    it("gives the counts: in the search, in the channel, pages, and how many the search left out", () => {
      expect(S.makeSelectTotalClaimsInChannelSearch(CHANNEL)(state)).toBe(8);
      expect(S.makeSelectTotalPagesInChannelSearch(CHANNEL)(state)).toBe(2);
      expect(S.makeSelectTotalItemsForChannel(CHANNEL)(state)).toBe(25);
      expect(S.makeSelectTotalPagesForChannel(CHANNEL, 10)(state)).toBe(3);
      expect(S.makeSelectOmittedCountForChannel(CHANNEL)(state)).toBe(17);
      expect(S.makeSelectOmittedCountForChannel("lbry://@other#d")(state)).toBe(0);
      expect(S.makeSelectFetchingChannelClaims(CHANNEL)(state)).toBe(2);
    });
  });

  describe("what a claim says about itself", () => {
    it("gives the metadata, null for a uri that resolved to nothing, and undefined for one never resolved", () => {
      const video = claim("video", "a", { value: { title: "T", tags: ["art", "music"] } });
      const state = root([video], { claimsByUri: { [video.permanent_url]: video.claim_id, "lbry://gone": null } });
      expect(S.selectMetadataForUri(state, video.permanent_url)).toBe(video.value);
      expect(S.selectMetadataForUri(state, "lbry://gone")).toBeNull();
      expect(S.selectMetadataForUri(state, "lbry://never")).toBeUndefined();
      expect(S.makeSelectMetadataForUri("lbry://gone")(state)).toBeNull();
      expect(S.selectTitleForUri(state, video.permanent_url)).toBe("T");
      expect(S.makeSelectMetadataItemForUri(video.permanent_url, "title")(state)).toBe("T");
      expect(S.makeSelectMetadataItemForUri("lbry://never", "title")(state)).toBeUndefined();
      expect(S.selectTagsForUri(state, video.permanent_url)).toEqual(["art", "music"]);
      expect(S.makeSelectTagsForUri("lbry://never")(state)).toEqual([]);
    });

    it("dates a claim by its release time, else by when it was created", () => {
      const released = claim("a", "a", { value: { release_time: 1000 }, meta: { creation_timestamp: 5 } });
      const created = claim("b", "b", { value: {}, meta: { creation_timestamp: 2000 } });
      const undated = claim("c", "c", { value: {} });
      const state = root([released, created, undated]);
      expect(S.selectDateForUri(state, released.permanent_url)).toEqual(new Date(1000000));
      expect(S.selectDateForUri(state, created.permanent_url)).toEqual(new Date(2000000));
      expect(S.selectDateForUri(state, undated.permanent_url)).toBeUndefined();
    });

    it("gives the amount, and the effective amount as a number", () => {
      const video = claim("video", "a", { amount: "2.5", meta: { effective_amount: "12.5" } });
      const state = root([video]);
      expect(S.makeSelectAmountForUri(video.permanent_url)(state)).toBe("2.5");
      expect(S.makeSelectEffectiveAmountForUri(video.permanent_url)(state)).toBe(12.5);
    });

    it("gives the content type, and whether the claim has a source or is a placeholder for a stream", () => {
      const video = claim("video", "a");
      const placeholder = claim("live", "b", { value: {} });
      const empty = claim("empty", "c", { value: undefined });
      const state = root([video, placeholder, empty]);
      expect(S.makeSelectContentTypeForUri(video.permanent_url)(state)).toBe("video/mp4");
      expect(S.makeSelectClaimHasSource(video.permanent_url)(state)).toBe(true);
      expect(S.makeSelectClaimIsStreamPlaceholder(video.permanent_url)(state)).toBe(false);
      expect(S.makeSelectClaimHasSource(placeholder.permanent_url)(state)).toBe(false);
      expect(S.makeSelectClaimIsStreamPlaceholder(placeholder.permanent_url)(state)).toBe(true);
      expect(S.makeSelectClaimHasSource(empty.permanent_url)(state)).toBe(false);
      expect(S.makeSelectClaimIsStreamPlaceholder(empty.permanent_url)(state)).toBe(true);
      expect(S.makeSelectClaimHasSource("lbry://never")(state)).toBe(false);
    });

    it("gives the thumbnail and cover over https, trimmed", () => {
      const channel = claim("@chan", "a", {
        value_type: "channel",
        value: { thumbnail: { url: " http://img.test/t.png " }, cover: { url: "http://img.test/c.png" } },
      });
      const video = claim("video", "b", { signing_channel: channel });
      const bare = claim("bare", "c", { value: undefined });
      const state = root([channel, video, bare]);
      expect(S.selectThumbnailForUri(state, channel.permanent_url)).toBe("https://img.test/t.png");
      expect(S.makeSelectCoverForUri(channel.permanent_url)(state)).toBe("https://img.test/c.png");
      expect(S.makeSelectCoverForUri(video.permanent_url)(state)).toBe("https://img.test/c.png");
      expect(S.makeSelectAvatarForUri(video.permanent_url)(state)).toBe("https://img.test/t.png");
      expect(S.makeSelectCoverForUri(bare.permanent_url)(state)).toBeUndefined();
      expect(S.makeSelectAvatarForUri(bare.permanent_url)(state)).toBe(false);
      expect(S.selectThumbnailForUri(state, "lbry://never")).toBeUndefined();
    });

    it("gives the channel that signed a claim only when the signature is valid", () => {
      const channel = {
        canonical_url: "lbry://@chan#c",
        permanent_url: `lbry://@chan#${id("c")}`,
        value: { tags: ["news"] },
      };
      const signed = claim("signed", "a", { signing_channel: channel, is_channel_signature_valid: true });
      const forged = claim("forged", "b", { signing_channel: channel, is_channel_signature_valid: false });
      const own = claim("@own", "d", { value_type: "channel" });
      const state = root([signed, forged, own]);
      expect(S.makeSelectChannelForClaimUri(signed.permanent_url)(state)).toBe("@chan#c");
      expect(S.makeSelectChannelForClaimUri(signed.permanent_url, true)(state)).toBe("lbry://@chan#c");
      expect(S.makeSelectChannelForClaimUri(forged.permanent_url)(state)).toBeNull();
      expect(S.makeSelectChannelPermUrlForClaimUri(signed.permanent_url)(state)).toBe(channel.permanent_url);
      expect(S.makeSelectChannelPermUrlForClaimUri(forged.permanent_url)(state)).toBeNull();
      expect(S.makeSelectChannelPermUrlForClaimUri(own.permanent_url)(state)).toBe(own.permanent_url);
      expect(S.makeSelectTagInClaimOrChannelForUri(signed.permanent_url, "news")(state)).toBe(true);
      expect(S.makeSelectTagInClaimOrChannelForUri(signed.permanent_url, "sport")(state)).toBe(false);
    });

    it("knows mature claims by their tags, and counts them", () => {
      const mature = claim("m", "a", { value: { tags: ["mature"] } });
      const plain = claim("p", "b");
      const state = root([mature, plain]);
      expect(S.selectClaimIsNsfwForUri(state, mature.permanent_url)).toBe(true);
      expect(S.selectClaimIsNsfwForUri(state, plain.permanent_url)).toBe(false);
      expect(S.selectClaimIsNsfwForUri(state, "lbry://never")).toBe(false);
      expect(S.makeSelectClaimIsNsfw(mature.permanent_url)(state)).toBe(true);
      expect(S.makeSelectNsfwCountFromUris([mature.permanent_url, plain.permanent_url, "lbry://never"])(state)).toBe(1);
    });

    it("reads the urls of a claim", () => {
      const video = claim("video", "a");
      const state = root([video]);
      expect(S.selectCanonicalUrlForUri(state, video.permanent_url)).toBe(video.canonical_url);
      expect(S.selectPermanentUrlForUri(state, video.canonical_url)).toBe(video.permanent_url);
      expect(S.selectShortUrlForUri(state, video.permanent_url)).toBe(video.short_url);
      expect(S.makeSelectCanonicalUrlForUri("lbry://never")(state)).toBeUndefined();
    });
  });

  describe("stake and supports", () => {
    const channel = (amount: string, support: string) =>
      claim("@chan", "a", { amount, meta: { support_amount: support } });

    it("adds a channel's own amount to its supports, and is 0 when either is missing", () => {
      const uri = channel("1", "1").permanent_url;
      expect(S.selectTotalStakedAmountForChannelUri(root([channel("1.5", "2.5")]), uri)).toBe(4);
      expect(S.selectTotalStakedAmountForChannelUri(root([claim("@chan", "a", { amount: "1.5" })]), uri)).toBe(0);
      expect(S.selectTotalStakedAmountForChannelUri(root(), uri)).toBe(0);
    });

    it.each([
      ["0.2", 1],
      ["1", 2],
      ["49.9", 2],
      ["50", 3],
      ["250", 4],
      ["1000", 5],
    ])("a channel with %s staked is level %i", (support, level) => {
      const chan = channel("0.0001", String(Number(support) - 0.0001));
      expect(S.selectStakedLevelForChannelUri(root([chan]), chan.permanent_url)).toBe(level);
    });

    it("adds up my supports on a claim of mine, and gives null for someone else's claim", () => {
      const mine = claim("mine", "a", { is_my_output: true });
      const theirs = claim("theirs", "b");
      const supports = {
        "s1:0": { claim_id: mine.claim_id, amount: "1.5" },
        "s2:0": { claim_id: mine.claim_id, amount: "2" },
        "s3:0": { claim_id: theirs.claim_id, amount: "9" },
      };
      const state = root([mine, theirs], {}, { supports });
      expect(S.makeSelectSupportsForUri(mine.permanent_url)(state)).toBe(3.5);
      expect(S.makeSelectSupportsForUri(theirs.permanent_url)(state)).toBeNull();
    });
  });

  it("finds my pending claim for a name, by stream or channel name", () => {
    const pending = { claim_id: id("a"), normalized_name: "video" };
    const state = root([], { pendingById: { [pending.claim_id]: pending } });
    expect(S.makeSelectPendingClaimForUri("lbry://video")(state)).toBe(pending);
    expect(S.makeSelectPendingClaimForUri("lbry://other")(state)).toBeNull();
    expect(S.makeSelectPendingClaimForUri("lbry://a b?")(state)).toBeNull();
  });

  it("says whether a uri is resolving, a claim search is running, and a file is reflecting", () => {
    const video = claim("video", "a");
    const reflecting = { progress: 40 };
    const state = root([video], {
      resolvingUris: ["lbry://a"],
      fetchingClaimSearchByQuery: { q: true },
      reflectingById: { [video.claim_id]: reflecting },
    });
    expect(S.selectIsUriResolving(state, "lbry://a")).toBe(true);
    expect(S.selectIsUriResolving(state, "lbry://b")).toBe(false);
    expect(S.selectFetchingClaimSearch(state)).toBe(true);
    expect(S.makeSelectReflectingClaimForUri(video.permanent_url)(state)).toBe(reflecting);
  });

  it("says a claim is censored for a DMCA notice only when that is the reason given", () => {
    const state = root([], {
      blacklistedByUri: { "lbry://a": { name: "@LBRY-DMCA" }, "lbry://b": { name: "@other" } },
    });
    expect(S.makeSelectBlacklistedDueToDMCA("lbry://a")(state)).toBe(true);
    expect(S.makeSelectBlacklistedDueToDMCA("lbry://b")(state)).toBe(false);
    expect(S.makeSelectBlacklistedDueToDMCA("lbry://c")(state)).toBe(false);
  });
});
