// The comments selectors need lbryinc's blacklist, filtered and cost selectors; the whole of lbryinc pulls in the app.
jest.mock("lbryinc", () => ({
  ...jest.requireActual("../../../../extras/lbryinc/redux/selectors/blacklist"),
  ...jest.requireActual("../../../../extras/lbryinc/redux/selectors/filtered"),
  ...jest.requireActual("../../../../extras/lbryinc/redux/selectors/cost_info"),
}));
// The homepages are built outside the app; the settings selectors only look codes up in them.
jest.mock("homepages", () => ({ en: {} }), { virtual: true });
jest.mock("lbry", () => ({ __esModule: true, default: { getMediaType: () => "unknown" } }));

import * as Selectors from "redux/selectors/comments";

// The cached selectors are typed for one argument though they take the uri as well.
const S = Selectors as any;

const id = (letter: string) => letter.repeat(40);
const URI = `lbry://video#${id("a")}`;
const CLAIM = id("a");
const channel = (name: string, letter: string, extra: any = {}) => ({
  claim_id: id(letter),
  name: `@${name}`,
  value_type: "channel",
  canonical_url: `lbry://@${name}#${letter}`,
  permanent_url: `lbry://@${name}#${id(letter)}`,
  txid: `tx-${letter}`,
  nout: 0,
  value: {},
  ...extra,
});
const ALICE = channel("alice", "b");
const BOB = channel("bob", "c");
const comment = (commentId: string, author: any = ALICE, extra: any = {}) => ({
  comment_id: commentId,
  claim_id: CLAIM,
  channel_id: author.claim_id,
  channel_url: author.permanent_url,
  comment: `text ${commentId}`,
  ...extra,
});
const root = (comments: any = {}, options: any = {}): any => {
  const list: any[] = comments.list || [];
  const claims = [
    { claim_id: CLAIM, name: "video", permanent_url: URI, ...options.claim },
    ...(options.channels || []),
  ];
  const { list: _list, ...rest } = comments;
  return {
    comments: {
      commentById: Object.fromEntries(list.map((c) => [c.comment_id, c])),
      byId: { [CLAIM]: list.map((c) => c.comment_id) },
      topLevelCommentsById: { [CLAIM]: list.filter((c) => !c.parent_id).map((c) => c.comment_id) },
      repliesByParentId: {},
      commentsByUri: { [URI]: CLAIM },
      moderationDelegatorsById: {},
      superChatsByUri: {},
      ...rest,
    },
    claims: {
      byId: Object.fromEntries(claims.map((c) => [c.claim_id, c])),
      claimsByUri: Object.fromEntries(
        claims.flatMap((c) => [c.permanent_url, c.canonical_url].filter(Boolean).map((u) => [u, c.claim_id]))
      ),
      pendingById: {},
      myClaims: options.myClaims,
      myChannelClaims: options.myChannels,
    },
    blocked: { blockedChannels: options.muted || [] },
    settings: { clientSettings: {} },
    blacklist: { blackListedOutpoints: options.blacklisted || [] },
    filtered: { filteredOutpoints: options.filtered || [] },
    subscriptions: { subscriptions: options.subscriptions || [] },
    search: { results: options.mentionResults || [], mentionQuery: options.mentionQuery },
  };
};
const ids = (comments: any[]) => comments.map((c) => c.comment_id);

describe("comments selectors", () => {
  describe("block lists", () => {
    const lists = { moderationBlockList: ["a", "b", "c"], adminBlockList: ["d", "e"], moderatorBlockList: ["f", "g"] };

    it("gives each list newest first, and an empty list before it is fetched", () => {
      const state = root(lists);
      expect(S.selectModerationBlockList(state)).toEqual(["c", "b", "a"]);
      expect(S.selectAdminBlockList(state)).toEqual(["e", "d"]);
      expect(S.selectModeratorBlockList(state)).toEqual(["g", "f"]);
      expect(S.selectModerationBlockList(root())).toEqual([]);
      expect(S.selectAdminBlockList(root())).toEqual([]);
      expect(S.selectModeratorBlockList(root())).toEqual([]);
    });

    it("does not turn the stored lists round", () => {
      const state = root(lists);
      S.selectModerationBlockList(state);
      S.selectAdminBlockList(state);
      S.selectModeratorBlockList(state);
      expect(state.comments.moderationBlockList).toEqual(["a", "b", "c"]);
      expect(state.comments.adminBlockList).toEqual(["d", "e"]);
      expect(state.comments.moderatorBlockList).toEqual(["f", "g"]);
    });

    it("gives the same order when another part of the comments state changes", () => {
      const state = root(lists);
      const first = S.selectAdminBlockList(state);
      const later = { ...state, comments: { ...state.comments, isLoading: true } };
      expect(S.selectAdminBlockList(later)).toEqual(first);
      expect(S.selectModeratorBlockList(later)).toEqual(["g", "f"]);
      expect(S.selectModeratorBlockList({ ...later, comments: { ...later.comments, isLoading: false } })).toEqual([
        "g",
        "f",
      ]);
    });

    it("says whether a channel is on each list", () => {
      const state = root({ ...lists, moderatorBlockListDelegatorsMap: { f: ["creator1"] } });
      expect(S.makeSelectChannelIsBlocked("b")(state)).toBe(true);
      expect(S.makeSelectChannelIsBlocked("z")(state)).toBe(false);
      expect(S.makeSelectChannelIsAdminBlocked("d")(state)).toBe(true);
      expect(S.makeSelectChannelIsModeratorBlocked("f")(state)).toBe(true);
      expect(S.makeSelectChannelIsModeratorBlockedForCreator("f", "creator1")(state)).toBe(true);
      expect(S.makeSelectChannelIsModeratorBlockedForCreator("f", "creator2")(state)).toBe(false);
      expect(S.makeSelectChannelIsModeratorBlockedForCreator("g", "creator1")(state)).toBeFalsy();
    });

    it("says whether a block or unblock is under way for a uri, or for one creator", () => {
      const state = root({
        blockingByUri: { a: true },
        unBlockingByUri: { b: true },
        togglingForDelegatorMap: { c: ["creator1"] },
      });
      expect(S.makeSelectUriIsBlockingOrUnBlocking("a")(state)).toBe(true);
      expect(S.makeSelectUriIsBlockingOrUnBlocking("b")(state)).toBe(true);
      expect(S.makeSelectUriIsBlockingOrUnBlocking("z")(state)).toBeFalsy();
      expect(S.makeSelectIsTogglingForDelegator("c", "creator1")(state)).toBe(true);
      expect(S.makeSelectIsTogglingForDelegator("c", "creator2")(state)).toBe(false);
      expect(S.makeSelectIsTogglingForDelegator("z", "creator1")(state)).toBeFalsy();
    });
  });

  it("has an admin channel when any of my channels moderates globally", () => {
    expect(S.selectHasAdminChannel(root())).toBe(false);
    expect(S.selectHasAdminChannel(root({ moderationDelegatorsById: { a: { global: false }, b: null } }))).toBe(false);
    expect(
      S.selectHasAdminChannel(root({ moderationDelegatorsById: { a: { global: false }, b: { global: true } } }))
    ).toBe(true);
  });

  describe("comments in place of their ids", () => {
    const one = comment("one");
    const reply = comment("reply", BOB, { parent_id: "one" });

    it("gives the comments of each claim, the top-level ones, and the replies of each parent", () => {
      const state = root({ list: [one, reply], repliesByParentId: { one: ["reply"] } });
      expect(S.selectCommentsByClaimId(state)[CLAIM]).toEqual([one, reply]);
      expect(S.selectTopLevelCommentsByClaimId(state)[CLAIM]).toEqual([one]);
      expect(S.selectRepliesByParentId(state).one).toEqual([reply]);
      expect(S.makeSelectCommentForCommentId("reply")(state)).toBe(reply);
      expect(S.selectCommentIdsForUri(state, URI)).toEqual(["one", "reply"]);
      expect(S.makeSelectCommentIdsForUri(URI)(state)).toEqual(["one", "reply"]);
    });

    it("gives an empty list for a claim or parent whose list is null", () => {
      const state = root({ byId: { x: null }, topLevelCommentsById: { x: null }, repliesByParentId: { p: null } });
      expect(S.selectCommentsByClaimId(state).x).toEqual([]);
      expect(S.selectTopLevelCommentsByClaimId(state).x).toEqual([]);
      expect(S.selectRepliesByParentId(state).p).toEqual([]);
    });

    it("gives the pinned comments of a uri, and none for a uri without any", () => {
      const state = root({ list: [one], pinnedCommentsById: { [CLAIM]: ["one"] } });
      expect(S.selectPinnedCommentsForUri(state, URI)).toEqual([one]);
      expect(S.selectPinnedCommentsForUri(state, "lbry://other#f")).toEqual([]);
    });

    it("gives the totals for a uri, and 0 for one with no comments fetched", () => {
      const state = root({
        totalCommentsById: { [CLAIM]: 12 },
        topLevelTotalCommentsById: { [CLAIM]: 9 },
        topLevelTotalPagesById: { [CLAIM]: 3 },
        repliesTotalPagesByParentId: { one: 2 },
      });
      expect(S.makeSelectTotalCommentsCountForUri(URI)(state)).toBe(12);
      expect(S.makeSelectTopLevelTotalCommentsForUri(URI)(state)).toBe(9);
      expect(S.makeSelectTopLevelTotalPagesForUri(URI)(state)).toBe(3);
      expect(S.makeSelectTotalReplyPagesForParentId("one")(state)).toBe(2);
      expect(S.makeSelectTotalCommentsCountForUri("lbry://other")(state)).toBe(0);
      expect(S.makeSelectTotalReplyPagesForParentId("nope")(state)).toBe(0);
    });
  });

  describe("comments shown for a uri", () => {
    const fromAlice = comment("a1", ALICE);
    const fromBob = comment("b1", BOB);
    const shown = (options: any = {}, comments: any = {}) =>
      ids(S.selectCommentsForUri(root({ list: [fromAlice, fromBob], ...comments }, options), URI));

    it("shows all of them when nothing filters them, including ones whose author is not resolved yet", () => {
      expect(shown()).toEqual(["a1", "b1"]);
      expect(shown({ channels: [ALICE, BOB] })).toEqual(["a1", "b1"]);
    });

    it("gives an empty list for a uri with no comments", () => {
      expect(S.selectCommentsForUri(root(), "lbry://other#f")).toEqual([]);
      expect(S.selectTopLevelCommentsForUri(root(), "lbry://other#f")).toEqual([]);
    });

    it("leaves out an entry whose comment is gone", () => {
      expect(shown({}, { byId: { [CLAIM]: ["a1", "deleted", "b1"] } })).toEqual(["a1", "b1"]);
    });

    it("hides comments from channels I have muted or blocked", () => {
      expect(shown({ muted: [BOB.permanent_url] })).toEqual(["a1"]);
      expect(shown({}, { moderationBlockList: [ALICE.permanent_url] })).toEqual(["b1"]);
    });

    it("hides comments from channels on the blacklist or the filter list, and from mature channels", () => {
      expect(shown({ channels: [ALICE, BOB], blacklisted: [{ txid: "tx-b", nout: 0 }] })).toEqual(["b1"]);
      expect(shown({ channels: [ALICE, BOB], filtered: [{ txid: "tx-c", nout: 0 }] })).toEqual(["a1"]);
      const mature = channel("bob", "c", { value: { tags: ["mature"] } });
      expect(shown({ channels: [ALICE, mature] })).toEqual(["a1"]);
    });

    it("always shows my own comments, even when my channel is on one of those lists", () => {
      const options = { channels: [ALICE, BOB], blacklisted: [{ txid: "tx-b", nout: 0 }], myClaims: [ALICE.claim_id] };
      expect(shown({ ...options, myChannels: [ALICE.claim_id] })).toEqual(["a1", "b1"]);
      const flagged = channel("alice", "b", { is_my_output: true });
      expect(shown({ ...options, channels: [flagged, BOB], myChannels: [BOB.claim_id] })).toEqual(["a1", "b1"]);
    });

    it("copes with my channels being loaded while my claims are not", () => {
      expect(shown({ channels: [ALICE, BOB], myChannels: [BOB.claim_id], myClaims: undefined })).toEqual(["a1", "b1"]);
    });

    it("gives the top-level comments, all of them or the first few", () => {
      const reply = comment("r1", BOB, { parent_id: "a1" });
      const state = root({ list: [fromAlice, fromBob, reply] });
      expect(ids(S.selectTopLevelCommentsForUri(state, URI))).toEqual(["a1", "b1"]);
      expect(ids(S.selectTopLevelCommentsForUri(state, URI, 1))).toEqual(["a1"]);
    });

    it("gives the replies to a comment with the same filtering, and null when there are none", () => {
      const r1 = comment("r1", ALICE, { parent_id: "a1" });
      const r2 = comment("r2", BOB, { parent_id: "a1" });
      const state = root(
        { list: [fromAlice, r1, r2], repliesByParentId: { a1: ["r1", "r2"] } },
        { muted: [BOB.permanent_url] }
      );
      expect(ids(S.selectRepliesForParentId(state, "a1"))).toEqual(["r1"]);
      expect(S.selectRepliesForParentId(state, "r1")).toBeNull();
    });
  });

  it("reads my and others' reactions for one comment", () => {
    const state = root({
      myReactsByCommentId: { "c1:chan": ["like"] },
      othersReactsByCommentId: { "c1:chan": { like: 3 } },
    });
    expect(S.selectMyReactsForComment(state, "c1:chan")).toEqual(["like"]);
    expect(S.selectOthersReactsForComment(state, "c1:chan")).toEqual({ like: 3 });
    expect(S.selectMyReactsForComment(state, "nope")).toBeUndefined();
    expect(S.selectMyReactsForComment(root(), "c1:chan")).toBeUndefined();
  });

  it("gives the super chats and their total for a uri, and 0 for a uri with none", () => {
    const chats = [comment("s1", ALICE, { support_amount: 5 })];
    const state = root({ superChatsByUri: { [URI]: { comments: chats, totalAmount: 5 } } });
    expect(S.selectSuperChatsForUri(state, URI)).toBe(chats);
    expect(S.selectSuperChatTotalAmountForUri(state, URI)).toBe(5);
    expect(S.selectSuperChatsForUri(state, "lbry://other")).toBeUndefined();
    expect(S.selectSuperChatTotalAmountForUri(state, "lbry://other")).toBe(0);
  });

  describe("who can be mentioned", () => {
    it("offers the creator, the commenters once each, my subscriptions and the search results", () => {
      const creator = channel("creator", "d");
      const carol = channel("carol", "e");
      const found = channel("found", "f");
      const state = root(
        { list: [comment("a1", ALICE), comment("a2", ALICE), comment("b1", BOB)] },
        {
          claim: { signing_channel: creator, is_channel_signature_valid: true },
          channels: [ALICE, carol, found],
          subscriptions: [
            { channelName: "@carol", uri: carol.permanent_url },
            { channelName: "@gone", uri: "lbry://@gone#9" },
          ],
          mentionResults: [found.permanent_url, "lbry://@unresolved#8"],
          mentionQuery: "@fo",
        }
      );
      expect(S.selectChannelMentionData(state, URI)).toEqual({
        canonicalCreatorUri: creator.canonical_url,
        commentorUris: [ALICE.permanent_url, BOB.permanent_url],
        canonicalCommentors: [ALICE.canonical_url],
        canonicalSubscriptions: [carol.canonical_url],
        canonicalSearch: [found.canonical_url],
        hasNewResolvedResults: true,
        query: "@fo",
      });
    });

    it("offers nothing for a uri with no comments, subscriptions or search results", () => {
      expect(S.selectChannelMentionData(root(), URI)).toMatchObject({
        canonicalCreatorUri: null,
        commentorUris: [],
        canonicalCommentors: [],
        canonicalSubscriptions: [],
        canonicalSearch: [],
        hasNewResolvedResults: false,
      });
    });
  });
});
