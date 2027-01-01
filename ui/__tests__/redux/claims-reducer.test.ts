import * as ACTIONS from "constants/action_types";
import { claimsReducer as reducer } from "redux/reducers/claims";

const init = (): any => reducer(undefined, { type: "@@INIT" });
const act = (state: any, type: string, data: any = {}): any => reducer(state, { type, data });
const snapshot = (state: any) => JSON.parse(JSON.stringify(state));

const claim = (id: string, extra: any = {}) => ({
  claim_id: id,
  name: `name-${id}`,
  canonical_url: `lbry://name-${id}#${id[0]}`,
  permanent_url: `lbry://name-${id}#${id}`,
  type: "claim",
  confirmations: 5,
  ...extra,
});
const channel = (id: string, extra: any = {}) =>
  claim(id, {
    name: `@chan-${id}`,
    canonical_url: `lbry://@chan-${id}#${id[0]}`,
    permanent_url: `lbry://@chan-${id}#${id}`,
    value_type: "channel",
    meta: { claims_in_channel: 3 },
    ...extra,
  });
const resolve = (state: any, resolveInfo: any) => act(state, ACTIONS.RESOLVE_URIS_COMPLETED, { resolveInfo });

describe("claims reducer: resolving", () => {
  it("returns the same state for an action it does not know", () => {
    const state = init();
    expect(reducer(state, { type: "SOMETHING_ELSE" })).toBe(state);
  });

  it("lists uris being resolved, each once", () => {
    let state = act(init(), ACTIONS.RESOLVE_URIS_STARTED, { uris: ["lbry://a", "lbry://b"] });
    state = act(state, ACTIONS.RESOLVE_URIS_STARTED, { uris: ["lbry://b", "lbry://c"] });
    expect(state.resolvingUris).toEqual(["lbry://a", "lbry://b", "lbry://c"]);
  });

  it("stores a resolved stream under the uri asked for and its canonical and permanent urls", () => {
    const stream = claim("aaa");
    const started = act(init(), ACTIONS.RESOLVE_URIS_STARTED, { uris: ["lbry://short", "lbry://other"] });
    const state = resolve(started, { "lbry://short": { stream } });
    expect(state.byId.aaa).toBe(stream);
    expect(state.claimsByUri).toMatchObject({
      "lbry://short": "aaa",
      [stream.canonical_url]: "aaa",
      [stream.permanent_url]: "aaa",
    });
    expect(state.resolvingUris).toEqual(["lbry://other"]);
  });

  it("stores the channel that signed a stream too, without pointing the stream's uri at it", () => {
    const signer = channel("ccc");
    const stream = claim("aaa", { signing_channel: signer });
    const state = resolve(init(), { "lbry://short": { stream } });
    expect(state.byId.ccc).toBe(signer);
    expect(state.claimsByUri["lbry://short"]).toBe("aaa");
    expect(state.claimsByUri[signer.permanent_url]).toBe("ccc");
  });

  it("stores a resolved channel with its claim count, under the uri asked for and its canonical url", () => {
    const chan = channel("ccc");
    const state = resolve(init(), { "lbry://@chan": { channel: chan, claimsInChannel: 12 } });
    expect(state.claimsByUri["lbry://@chan"]).toBe("ccc");
    expect(state.channelClaimCounts).toEqual({ "lbry://@chan": 12, [chan.canonical_url]: 12 });
  });

  it("stores a resolved collection", () => {
    const collection = claim("lll", { value_type: "collection" });
    const state = resolve(init(), { "lbry://list": { collection } });
    expect(state.byId.lll).toBe(collection);
    expect(state.claimsByUri["lbry://list"]).toBe("lll");
  });

  it("records a uri that resolved to nothing as null, which is not the same as never asked", () => {
    const state = resolve(act(init(), ACTIONS.RESOLVE_URIS_STARTED, { uris: ["lbry://gone"] }), { "lbry://gone": {} });
    expect(state.claimsByUri["lbry://gone"]).toBeNull();
    expect("lbry://never" in state.claimsByUri).toBe(false);
    expect(state.resolvingUris).toEqual([]);
  });

  it("records why a uri is censored", () => {
    const errorCensor = { text: "blocked", censor_id: "x" };
    expect(resolve(init(), { "lbry://bad": { errorCensor } }).blacklistedByUri["lbry://bad"]).toBe(errorCensor);
  });

  it("adds my own streams and collections to my claims, each once", () => {
    let state = resolve(init(), { "lbry://mine": { stream: claim("aaa", { is_my_output: true }) } });
    state = resolve(state, {
      "lbry://mine": { stream: claim("aaa", { is_my_output: true }) },
      "lbry://list": { collection: claim("lll", { is_my_output: true }) },
      "lbry://theirs": { stream: claim("bbb") },
    });
    expect(state.myClaims).toEqual(["aaa", "lll"]);
  });

  it("keeps a pending edit's own fields over the resolved ones, with the resolved meta", () => {
    const pending = claim("aaa", { confirmations: 0, value: { title: "New title" } });
    let state = act(init(), ACTIONS.UPDATE_PENDING_CLAIMS, { claims: [pending] });
    state = resolve(state, {
      "lbry://short": { stream: claim("aaa", { value: { title: "Old title" }, meta: { effective_amount: "5" } }) },
    });
    expect(state.byId.aaa.value.title).toBe("New title");
    expect(state.byId.aaa.meta).toEqual({ effective_amount: "5" });
  });

  it("does not change the previous state", () => {
    const start = resolve(init(), { "lbry://short": { stream: claim("aaa") } });
    const before = snapshot(start);
    resolve(start, { "lbry://@chan": { channel: channel("ccc"), claimsInChannel: 2 }, "lbry://gone": {} });
    expect(snapshot(start)).toEqual(before);
  });
});

describe("claims reducer: my claims, channels and collections", () => {
  const mine = (items: any[], extra: any = {}, state = init()) =>
    act(state, ACTIONS.FETCH_CLAIM_LIST_MINE_COMPLETED, {
      result: { items, page: 1, total_items: items.length, ...extra },
    });

  it("stores a page of my claims with its number and total", () => {
    const started = act(init(), ACTIONS.FETCH_CLAIM_LIST_MINE_STARTED);
    expect(started.isFetchingClaimListMine).toBe(true);
    const state = mine([claim("aaa"), claim("bbb")], { page: 2, total_items: 40 }, started);
    expect(state.isFetchingClaimListMine).toBe(false);
    expect(state.myClaims).toEqual(["aaa", "bbb"]);
    expect(state.myClaimsPageResults).toEqual([claim("aaa").permanent_url, claim("bbb").permanent_url]);
    expect(state.myClaimsPageNumber).toBe(2);
    expect(state.myClaimsPageTotalResults).toBe(40);
  });

  it("holds an unconfirmed claim as pending, and leaves out things that are not claims", () => {
    const state = mine([claim("aaa", { confirmations: 0 }), claim("sss", { type: "support" }), claim("bbb")]);
    expect(Object.keys(state.pendingById)).toEqual(["aaa"]);
    expect(state.myClaims).toEqual(["aaa", "bbb"]);
    expect(state.byId.sss).toBeUndefined();
  });

  it("replaces the page results on the next page, and keeps adding to my claims", () => {
    const state = mine([claim("bbb")], { page: 2 }, mine([claim("aaa")]));
    expect(state.myClaimsPageResults).toEqual([claim("bbb").permanent_url]);
    expect(state.myClaims).toEqual(["aaa", "bbb"]);
  });

  it("stores the whole list of my claims when asked for all of them", () => {
    const started = act(init(), ACTIONS.FETCH_ALL_CLAIM_LIST_MINE_STARTED);
    expect(started.isFetchingAllClaimListMine).toBe(true);
    const items = [claim("aaa")];
    expect(act(started, ACTIONS.FETCH_ALL_CLAIM_LIST_MINE_COMPLETED, { result: { items } })).toMatchObject({
      isFetchingAllClaimListMine: false,
      allClaimListMine: items,
    });
  });

  describe("channels", () => {
    const channels = (claims: any[], state = init()) => act(state, ACTIONS.FETCH_CHANNEL_LIST_COMPLETED, { claims });

    it("stores my channels with their claim counts", () => {
      const started = act(init(), ACTIONS.FETCH_CHANNEL_LIST_STARTED);
      expect(started.fetchingMyChannels).toBe(true);
      const chan = channel("ccc");
      const state = channels([chan], started);
      expect(state.fetchingMyChannels).toBe(false);
      expect(state.myChannelClaims).toEqual(["ccc"]);
      expect(state.myClaims).toEqual(["ccc"]);
      expect(state.channelClaimCounts).toEqual({ [chan.canonical_url]: 3, [chan.permanent_url]: 3 });
    });

    it("says there are none with null, which is not the same as not fetched yet", () => {
      expect(init().myChannelClaims).toBeUndefined();
      expect(channels([]).myChannelClaims).toBeNull();
    });

    it("holds an unconfirmed channel as pending", () => {
      expect(Object.keys(channels([channel("ccc", { confirmations: 0 })]).pendingById)).toEqual(["ccc"]);
    });

    it("takes a channel that comes without meta", () => {
      const state = channels([channel("ccc", { meta: undefined })]);
      expect(state.myChannelClaims).toEqual(["ccc"]);
    });

    it("stops fetching on failure and keeps the channels it had", () => {
      const state = act(
        act(channels([channel("ccc")]), ACTIONS.FETCH_CHANNEL_LIST_STARTED),
        ACTIONS.FETCH_CHANNEL_LIST_FAILED
      );
      expect(state.fetchingMyChannels).toBe(false);
      expect(state.myChannelClaims).toEqual(["ccc"]);
    });

    it("tracks creating and updating a channel, with the error on failure", () => {
      const creating = act(init(), ACTIONS.CREATE_CHANNEL_STARTED);
      expect(creating).toMatchObject({ creatingChannel: true, createChannelError: null });
      expect(act(creating, ACTIONS.CREATE_CHANNEL_COMPLETED).creatingChannel).toBe(false);
      const failed = act(creating, ACTIONS.CREATE_CHANNEL_FAILED, "Name taken");
      expect(failed).toMatchObject({ creatingChannel: false, createChannelError: "Name taken" });

      const updating = act(failed, ACTIONS.UPDATE_CHANNEL_STARTED);
      expect(updating.updatingChannel).toBe(true);
      expect(act(updating, ACTIONS.UPDATE_CHANNEL_COMPLETED).updatingChannel).toBe(false);
      const updateFailed = act(updating, ACTIONS.UPDATE_CHANNEL_FAILED, { message: "Not enough funds" });
      expect(updateFailed).toMatchObject({ updatingChannel: false, updateChannelError: "Not enough funds" });
      expect(act(updateFailed, ACTIONS.CLEAR_CHANNEL_ERRORS)).toMatchObject({
        createChannelError: null,
        updateChannelError: null,
      });
    });

    it("shows a channel import as pending until it completes", () => {
      const importing = act(init(), ACTIONS.IMPORT_CHANNEL_STARTED);
      expect(importing.pendingChannelImport).toBe(true);
      expect(act(importing, ACTIONS.IMPORT_CHANNEL_COMPLETED).pendingChannelImport).toBe(false);
      expect(Object.keys(importing).sort()).toEqual(Object.keys(init()).sort());
    });
  });

  describe("collections", () => {
    const collections = (claims: any[], state = init()) =>
      act(state, ACTIONS.FETCH_COLLECTION_LIST_COMPLETED, { claims });

    it("stores my collections, and an empty list when there are none", () => {
      const started = act(init(), ACTIONS.FETCH_COLLECTION_LIST_STARTED);
      expect(started.fetchingMyCollections).toBe(true);
      const state = collections([claim("lll"), claim("mmm", { confirmations: 0 })], started);
      expect(state.fetchingMyCollections).toBe(false);
      expect(state.myCollectionClaims).toEqual(["lll", "mmm"]);
      expect(Object.keys(state.pendingById)).toEqual(["mmm"]);
      expect(collections([]).myCollectionClaims).toEqual([]);
      expect(act(started, ACTIONS.FETCH_COLLECTION_LIST_FAILED).fetchingMyCollections).toBe(false);
    });

    it("adds a published collection to my collections and my claims, each once", () => {
      const publishing = act(init(), ACTIONS.COLLECTION_PUBLISH_STARTED);
      expect(publishing.creatingCollection).toBe(true);
      let state = act(publishing, ACTIONS.COLLECTION_PUBLISH_COMPLETED, { claimId: "lll" });
      state = act(state, ACTIONS.COLLECTION_PUBLISH_COMPLETED, { claimId: "lll" });
      expect(state).toMatchObject({ creatingCollection: false, myCollectionClaims: ["lll"], myClaims: ["lll"] });
    });

    it("records publish and update failures, and clears them", () => {
      const failed = act(init(), ACTIONS.COLLECTION_PUBLISH_FAILED, { error: "Too big" });
      expect(failed).toMatchObject({ creatingCollection: false, createCollectionError: "Too big" });
      const updating = act(failed, ACTIONS.COLLECTION_PUBLISH_UPDATE_STARTED);
      expect(updating.updatingCollection).toBe(true);
      expect(act(updating, ACTIONS.COLLECTION_PUBLISH_UPDATE_COMPLETED).updatingCollection).toBe(false);
      const updateFailed = act(updating, ACTIONS.COLLECTION_PUBLISH_UPDATE_FAILED, { error: "No funds" });
      expect(updateFailed).toMatchObject({ updatingCollection: false, updateCollectionError: "No funds" });
      expect(act(updateFailed, ACTIONS.CLEAR_COLLECTION_ERRORS)).toMatchObject({
        createCollectionError: null,
        updateCollectionError: null,
      });
    });
  });
});

describe("claims reducer: a channel's claims, page by page", () => {
  const URI = "lbry://@chan#c";
  const page = (state: any, n: number, claims: any[], claimsInChannel = 40) =>
    act(state, ACTIONS.FETCH_CHANNEL_CLAIMS_COMPLETED, { uri: URI, claims, claimsInChannel, page: n, totalPages: 2 });

  it("is fetching the page asked for until it arrives", () => {
    const started = act(init(), ACTIONS.FETCH_CHANNEL_CLAIMS_STARTED, { uri: URI, page: 2 });
    expect(started.fetchingChannelClaims).toEqual({ [URI]: 2 });
    expect(page(started, 2, []).fetchingChannelClaims).toEqual({});
  });

  it("keeps each page's claims and the ones seen across pages", () => {
    const state = page(page(init(), 1, [claim("aaa"), claim("bbb")]), 2, [claim("ccc")]);
    const held = state.paginatedClaimsByChannel[URI];
    expect(held[1]).toEqual(["aaa", "bbb"]);
    expect(held[2]).toEqual(["ccc"]);
    expect(Array.from(held.all)).toEqual(["aaa", "bbb", "ccc"]);
    expect(held).toMatchObject({ pageCount: 2, itemCount: 40 });
    expect(Object.keys(state.byId)).toEqual(["aaa", "bbb", "ccc"]);
  });

  it("starts the pages again when the channel's claim count has changed", () => {
    const state = page(page(init(), 1, [claim("aaa")]), 2, [claim("ccc")], 41);
    const held = state.paginatedClaimsByChannel[URI];
    expect(held[1]).toBeUndefined();
    expect(Array.from(held.all)).toEqual(["ccc"]);
    expect(held.itemCount).toBe(41);
  });

  it("takes a page with no claims field, and does not change the previous state's pages", () => {
    const first = page(init(), 1, [claim("aaa")]);
    const heldBefore = first.paginatedClaimsByChannel[URI];
    const second = page(first, 2, undefined as any);
    expect(second.paginatedClaimsByChannel[URI][2]).toEqual([]);
    expect(first.paginatedClaimsByChannel[URI]).toBe(heldBefore);
    expect(heldBefore[2]).toBeUndefined();
  });
});

describe("claims reducer: pending, confirmed and abandoned", () => {
  it("holds a new pending claim and lists it as mine, and a pending channel as my channel", () => {
    const state = act(init(), ACTIONS.UPDATE_PENDING_CLAIMS, {
      claims: [claim("aaa", { confirmations: 0 }), channel("ccc", { confirmations: 0 })],
    });
    expect(Object.keys(state.pendingById)).toEqual(["aaa", "ccc"]);
    expect(state.myClaims).toEqual(["aaa", "ccc"]);
    expect(state.myChannelClaims).toEqual(["ccc"]);
    expect(state.claimsByUri[claim("aaa").permanent_url]).toBe("aaa");
  });

  it("lays a pending edit over the resolved claim, keeping the resolved meta", () => {
    const start = resolve(init(), {
      "lbry://x": { stream: claim("aaa", { value: { title: "Old" }, meta: { reposted: 2 } }) },
    });
    const state = act(start, ACTIONS.UPDATE_PENDING_CLAIMS, {
      claims: [claim("aaa", { confirmations: 0, value: { title: "New" } })],
    });
    expect(state.byId.aaa.value.title).toBe("New");
    expect(state.byId.aaa.meta).toEqual({ reposted: 2 });
  });

  it("on confirmation replaces the pending set and updates the confirmed claims", () => {
    const pending = act(init(), ACTIONS.UPDATE_PENDING_CLAIMS, {
      claims: [claim("aaa", { confirmations: 0 }), claim("bbb", { confirmations: 0 })],
    });
    const stillPending = { bbb: claim("bbb", { confirmations: 0 }) };
    const state = act(pending, ACTIONS.UPDATE_CONFIRMED_CLAIMS, {
      claims: [claim("aaa", { confirmations: 1 })],
      pending: stillPending,
    });
    expect(state.pendingById).toBe(stillPending);
    expect(state.byId.aaa.confirmations).toBe(1);
    expect(pending.byId.aaa.confirmations).toBe(0);
  });

  describe("abandoning", () => {
    const held = () => {
      let state = act(init(), ACTIONS.FETCH_CLAIM_LIST_MINE_COMPLETED, {
        result: { items: [claim("aaa"), claim("bbb")], page: 1, total_items: 2 },
      });
      state = act(state, ACTIONS.FETCH_CHANNEL_LIST_COMPLETED, { claims: [channel("ccc")] });
      return act(state, ACTIONS.FETCH_COLLECTION_LIST_COMPLETED, { claims: [claim("lll")] });
    };
    const abandon = (state: any, claimId: string) =>
      act(act(state, ACTIONS.ABANDON_CLAIM_STARTED, { claimId }), ACTIONS.ABANDON_CLAIM_SUCCEEDED, { claimId });

    it("is abandoning from start until it succeeds", () => {
      const started = act(held(), ACTIONS.ABANDON_CLAIM_STARTED, { claimId: "aaa" });
      expect(started.abandoningById).toEqual({ aaa: true });
      expect(act(started, ACTIONS.ABANDON_CLAIM_SUCCEEDED, { claimId: "aaa" }).abandoningById).toEqual({});
    });

    it("forgets the claim everywhere: by id, by uri, my claims and the page shown", () => {
      const state = abandon(held(), "aaa");
      expect(state.byId.aaa).toBeUndefined();
      expect(Object.values(state.claimsByUri)).not.toContain("aaa");
      expect(state.myClaims).toEqual(["bbb", "ccc", "lll"]);
      expect(state.myClaimsPageResults).toEqual([claim("bbb").permanent_url]);
    });

    it("takes an abandoned channel or collection off its own list too", () => {
      expect(abandon(held(), "ccc").myChannelClaims).toEqual([]);
      expect(abandon(held(), "lll").myCollectionClaims).toEqual([]);
    });

    it("does not change the previous state, and copes with a claim it does not hold", () => {
      const start = held();
      const before = snapshot(start);
      abandon(start, "aaa");
      const state = abandon(start, "nope");
      expect(snapshot(start)).toEqual(before);
      expect(state.myClaims).toEqual(start.myClaims);
      expect(state.myClaimsPageResults).toEqual(start.myClaimsPageResults);
    });
  });
});

describe("claims reducer: claim search", () => {
  const found = (state: any, data: any) =>
    act(state, ACTIONS.CLAIM_SEARCH_COMPLETED, { resolveInfo: {}, pageSize: 20, ...data });

  it("is fetching a query until it completes or fails", () => {
    const started = act(init(), ACTIONS.CLAIM_SEARCH_STARTED, { query: "q1" });
    expect(started.fetchingClaimSearchByQuery).toEqual({ q1: true });
    expect(found(started, { query: "q1", urls: [] }).fetchingClaimSearchByQuery).toEqual({});
    expect(act(started, ACTIONS.CLAIM_SEARCH_FAILED, { query: "q1" }).fetchingClaimSearchByQuery).toEqual({});
  });

  it("stores the urls for the query and the claims that came with them", () => {
    const stream = claim("aaa");
    const state = found(init(), {
      query: "q1",
      urls: [stream.canonical_url],
      resolveInfo: { [stream.canonical_url]: { stream } },
    });
    expect(state.claimSearchByQuery.q1).toEqual([stream.canonical_url]);
    expect(state.byId.aaa).toBe(stream);
  });

  it("replaces the results, or adds the next page to them when appending", () => {
    const first = found(init(), { query: "q1", urls: ["a", "b"] });
    expect(found(first, { query: "q1", urls: ["z"] }).claimSearchByQuery.q1).toEqual(["z"]);
    const appended = found(first, { query: "q1", urls: ["c"], append: true });
    expect(appended.claimSearchByQuery.q1).toEqual(["a", "b", "c"]);
    expect(first.claimSearchByQuery.q1).toEqual(["a", "b"]);
    expect(found(init(), { query: "q2", urls: ["a"], append: true }).claimSearchByQuery.q2).toEqual(["a"]);
  });

  it("knows the last page was reached when a page comes back short", () => {
    const full = Array.from({ length: 20 }, (_, i) => `u${i}`);
    expect(found(init(), { query: "q1", urls: full }).claimSearchByQueryLastPageReached.q1).toBe(false);
    expect(found(init(), { query: "q1", urls: ["a"] }).claimSearchByQueryLastPageReached.q1).toBe(true);
  });

  it("on failure keeps results already shown and stops paging, or records that there are none", () => {
    const shown = found(init(), { query: "q1", urls: Array.from({ length: 20 }, (_, i) => `u${i}`) });
    const failedLater = act(shown, ACTIONS.CLAIM_SEARCH_FAILED, { query: "q1" });
    expect(failedLater.claimSearchByQuery.q1).toHaveLength(20);
    expect(failedLater.claimSearchByQueryLastPageReached.q1).toBe(true);
    expect(act(init(), ACTIONS.CLAIM_SEARCH_FAILED, { query: "q2" }).claimSearchByQuery.q2).toBeNull();
  });
});

describe("claims reducer: reposts, reflecting and purchases", () => {
  it("stores a repost pointing at the claim it reposts", () => {
    const original = claim("aaa");
    const start = act(resolve(init(), { "lbry://x": { stream: original } }), ACTIONS.CLAIM_REPOST_STARTED);
    expect(start).toMatchObject({ repostLoading: true, repostError: null });
    const repost = claim("rrr");
    const state = act(start, ACTIONS.CLAIM_REPOST_COMPLETED, { originalClaimId: "aaa", repostClaim: repost });
    expect(state.byId.rrr.reposted_claim).toBe(original);
    expect(state.claimsByUri[repost.permanent_url]).toBe("rrr");
    expect(state.repostLoading).toBe(false);
  });

  it("records a repost failure, and clears it", () => {
    const failed = act(act(init(), ACTIONS.CLAIM_REPOST_STARTED), ACTIONS.CLAIM_REPOST_FAILED, { error: "No funds" });
    expect(failed).toMatchObject({ repostLoading: false, repostError: "No funds" });
    expect(act(failed, ACTIONS.CLEAR_REPOST_ERROR).repostError).toBeNull();
  });

  describe("reflecting", () => {
    it("adds a file being reflected, without changing the previous state", () => {
      const start = init();
      const state = act(start, ACTIONS.ADD_FILES_REFLECTING, { claim_id: "aaa", name: "file" });
      expect(state.reflectingById).toEqual({
        aaa: { fileListItem: { claim_id: "aaa", name: "file" }, progress: 0, stalled: false },
      });
      expect(start.reflectingById).toEqual({});
      expect(state.reflectingById).not.toBe(start.reflectingById);
    });

    it("does not leak a reflecting file into a claims state made afterwards", () => {
      act(init(), ACTIONS.ADD_FILES_REFLECTING, { claim_id: "aaa" });
      expect(init().reflectingById).toEqual({});
    });

    it("replaces the reflecting set on an update, and stores the two checking flags", () => {
      const next = { bbb: { progress: 50 } };
      expect(act(init(), ACTIONS.UPDATE_FILES_REFLECTING, next).reflectingById).toBe(next);
      expect(act(init(), ACTIONS.TOGGLE_CHECKING_REFLECTING, true).checkingReflecting).toBe(true);
      expect(act(init(), ACTIONS.TOGGLE_CHECKING_PENDING, true).checkingPending).toBe(true);
    });
  });

  describe("purchases", () => {
    const purchases = (items: any[], extra: any = {}) =>
      act(act(init(), ACTIONS.PURCHASE_LIST_STARTED), ACTIONS.PURCHASE_LIST_COMPLETED, {
        result: { items, page: 1, total_items: items.length, ...extra },
      });

    it("stores a page of purchases, each claim carrying its receipt", () => {
      const state = purchases([{ txid: "t1", amount: "2.0", claim: claim("aaa") }], { page: 3, total_items: 50 });
      expect(state.myPurchases).toEqual([claim("aaa").canonical_url]);
      expect(state.byId.aaa.purchase_receipt).toEqual({ txid: "t1", amount: "2.0" });
      expect(state).toMatchObject({
        myPurchasesPageNumber: 3,
        myPurchasesPageTotalResults: 50,
        fetchingMyPurchases: false,
      });
    });

    it("leaves out a purchase whose claim was abandoned", () => {
      expect(purchases([{ txid: "t1" }, { txid: "t2", claim: claim("bbb") }]).myPurchases).toEqual([
        claim("bbb").canonical_url,
      ]);
    });

    it("records a failure to list them, which the next attempt clears", () => {
      const failed = act(act(init(), ACTIONS.PURCHASE_LIST_STARTED), ACTIONS.PURCHASE_LIST_FAILED, { error: "Boom" });
      expect(failed).toMatchObject({ fetchingMyPurchases: false, fetchingMyPurchasesError: "Boom" });
      expect(act(failed, ACTIONS.PURCHASE_LIST_STARTED).fetchingMyPurchasesError).toBeNull();
    });

    it("puts the receipt on a claim just bought and lists it, without changing the claim held before", () => {
      const stream = claim("aaa");
      const start = resolve(init(), { "lbry://x": { stream } });
      const state = act(start, ACTIONS.PURCHASE_URI_COMPLETED, { uri: "lbry://x", purchaseReceipt: { txid: "t1" } });
      expect(state.byId.aaa.purchase_receipt).toEqual({ txid: "t1" });
      expect(state.myPurchases).toEqual(["lbry://x"]);
      expect(state.purchaseUriSuccess).toBe(true);
      expect(start.byId.aaa.purchase_receipt).toBeUndefined();
      expect("purchase_receipt" in stream).toBe(false);
    });

    it("lists a purchase of a uri it holds no claim for, including one that resolved to nothing", () => {
      expect(act(init(), ACTIONS.PURCHASE_URI_COMPLETED, { uri: "lbry://y", purchaseReceipt: {} }).myPurchases).toEqual(
        ["lbry://y"]
      );
      const abandoned = act(
        resolve(init(), { "lbry://x": { stream: claim("aaa") } }),
        ACTIONS.ABANDON_CLAIM_SUCCEEDED,
        {
          claimId: "aaa",
        }
      );
      const stale = { ...abandoned, claimsByUri: { "lbry://x": "aaa" } };
      expect(
        act(stale, ACTIONS.PURCHASE_URI_COMPLETED, { uri: "lbry://x", purchaseReceipt: {} }).purchaseUriSuccess
      ).toBe(true);
    });

    it("clears the success flag on failure or when asked", () => {
      const bought = act(init(), ACTIONS.PURCHASE_URI_COMPLETED, { uri: "lbry://y", purchaseReceipt: {} });
      expect(act(bought, ACTIONS.PURCHASE_URI_FAILED).purchaseUriSuccess).toBe(false);
      expect(act(bought, ACTIONS.CLEAR_PURCHASED_URI_SUCCESS).purchaseUriSuccess).toBe(false);
    });
  });
});
