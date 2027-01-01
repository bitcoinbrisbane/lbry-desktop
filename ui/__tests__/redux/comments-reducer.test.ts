import * as ACTIONS from "constants/action_types";
import { BLOCK_LEVEL } from "constants/comment";
import reducer from "redux/reducers/comments";

const init = (): any => reducer(undefined, { type: "@@INIT" });
const act = (state: any, type: string, data: any = {}): any => reducer(state, { type, data });
const snapshot = (state: any) => JSON.parse(JSON.stringify(state));

const CLAIM = "claim1";
const URI = "lbry://video#claim1";
const comment = (id: string, extra: any = {}) => ({
  comment_id: id,
  claim_id: CLAIM,
  comment: `text ${id}`,
  channel_url: "lbry://@alice#aaa",
  ...extra,
});
const list = (state: any, comments: any[], extra: any = {}) =>
  act(state, ACTIONS.COMMENT_LIST_COMPLETED, {
    comments,
    claimId: CLAIM,
    uri: URI,
    totalItems: comments ? comments.length : 0,
    totalFilteredItems: comments ? comments.length : 0,
    totalPages: 1,
    creatorClaimId: "creator1",
    ...extra,
  });
const create = (state: any, c: any) =>
  act(state, ACTIONS.COMMENT_CREATE_COMPLETED, { comment: c, claimId: CLAIM, uri: URI });

describe("comments reducer: listing", () => {
  it("is loading from start until the list arrives or fails, per parent for replies", () => {
    const top = act(init(), ACTIONS.COMMENT_LIST_STARTED, {});
    expect(top).toMatchObject({ isLoading: true, isLoadingByParentId: {} });
    expect(act(top, ACTIONS.COMMENT_LIST_FAILED).isLoading).toBe(false);

    const replies = act(init(), ACTIONS.COMMENT_LIST_STARTED, { parentId: "p1" });
    expect(replies.isLoadingByParentId).toEqual({ p1: true });
    expect(list(replies, [], { parentId: "p1" }).isLoadingByParentId).toEqual({ p1: false });
  });

  it("stores a page of top-level comments, with pinned ones kept apart, and the totals", () => {
    const state = list(init(), [comment("a"), comment("b", { is_pinned: true }), comment("c")], {
      totalItems: 12,
      totalFilteredItems: 9,
      totalPages: 3,
    });
    expect(state.topLevelCommentsById[CLAIM]).toEqual(["a", "c"]);
    expect(state.pinnedCommentsById[CLAIM]).toEqual(["b"]);
    expect(state.byId[CLAIM]).toEqual(["a", "b", "c"]);
    expect(Object.keys(state.commentById)).toEqual(["a", "b", "c"]);
    expect(state.totalCommentsById[CLAIM]).toBe(12);
    expect(state.topLevelTotalCommentsById[CLAIM]).toBe(9);
    expect(state.topLevelTotalPagesById[CLAIM]).toBe(3);
    expect(state.commentsByUri[URI]).toBe(CLAIM);
    expect(state.isLoading).toBe(false);
  });

  it("adds the next page after the first, and does not repeat a top-level comment seen twice", () => {
    const first = list(init(), [comment("a"), comment("b")]);
    const second = list(first, [comment("b"), comment("c")]);
    expect(second.topLevelCommentsById[CLAIM]).toEqual(["a", "b", "c"]);
  });

  it("stores replies under their parent, with the parent's page count, leaving the claim's totals alone", () => {
    const top = list(init(), [comment("a")], { totalItems: 5 });
    const state = list(top, [comment("r1", { parent_id: "a" }), comment("r2", { parent_id: "a" })], {
      parentId: "a",
      totalPages: 4,
      totalItems: 2,
    });
    expect(state.repliesByParentId.a).toEqual(["r1", "r2"]);
    expect(state.repliesTotalPagesByParentId.a).toBe(4);
    expect(state.totalCommentsById[CLAIM]).toBe(5);
    expect(state.topLevelCommentsById[CLAIM]).toEqual(["a"]);
  });

  it("does not change the previous state when another page arrives", () => {
    const first = list(init(), [comment("a"), comment("p", { is_pinned: true })]);
    const withReplies = list(first, [comment("r1", { parent_id: "a" })], { parentId: "a" });
    const before = snapshot(withReplies);
    const lists = [
      withReplies.topLevelCommentsById[CLAIM],
      withReplies.pinnedCommentsById[CLAIM],
      withReplies.byId[CLAIM],
      withReplies.repliesByParentId.a,
    ];
    const next = list(withReplies, [comment("b"), comment("q", { is_pinned: true })]);
    const more = list(next, [comment("r2", { parent_id: "a" })], { parentId: "a" });
    expect(snapshot(withReplies)).toEqual(before);
    expect(more.topLevelCommentsById[CLAIM]).not.toBe(lists[0]);
    expect(more.pinnedCommentsById[CLAIM]).not.toBe(lists[1]);
    expect(more.byId[CLAIM]).not.toBe(lists[2]);
    expect(more.repliesByParentId.a).not.toBe(lists[3]);
  });

  it("records that comments are turned off for the creator, and stores nothing", () => {
    const state = list(init(), [comment("a")], { disabled: true });
    expect(state.settingsByChannelId.creator1).toEqual({ comments_enabled: false });
    expect(state.commentById).toEqual({});
    expect(state.topLevelCommentsById).toEqual({});
  });

  it("keeps the creator's other settings when it records that comments are on", () => {
    const start = { ...init(), settingsByChannelId: { creator1: { words: ["spam"] } } };
    expect(list(start, []).settingsByChannelId.creator1).toEqual({ words: ["spam"], comments_enabled: true });
  });

  it("takes a list with no comments field", () => {
    const state = list(init(), undefined as any, { totalItems: 0, totalFilteredItems: 0 });
    expect(state.totalCommentsById[CLAIM]).toBe(0);
    expect(state.byId).toEqual({});
  });

  describe("COMMENT_LIST_RESET", () => {
    it("forgets the claim's lists and totals and the reactions to its comments, and keeps other claims'", () => {
      let state = list(init(), [comment("a"), comment("p", { is_pinned: true })]);
      state = list(
        state,
        [comment("z", { claim_id: "claim2" }), comment("zp", { claim_id: "claim2", is_pinned: true })],
        { claimId: "claim2", uri: "lbry://other#claim2" }
      );
      state = act(state, ACTIONS.COMMENT_REACTION_LIST_COMPLETED, {
        myReactions: { a: { like: 1 }, z: { like: 1 } },
        othersReactions: { a: { like: 3 }, z: { like: 2 } },
        channelId: "chan",
        commentIds: ["a", "z"],
      });
      const reset = act(state, ACTIONS.COMMENT_LIST_RESET, { claimId: CLAIM });
      for (const key of [
        "byId",
        "totalCommentsById",
        "topLevelCommentsById",
        "topLevelTotalCommentsById",
        "pinnedCommentsById",
      ]) {
        expect(Object.keys(reset[key])).toEqual(["claim2"]);
      }
      expect(Object.keys(reset.myReactsByCommentId)).toEqual(["z:chan"]);
      expect(Object.keys(reset.othersReactsByCommentId)).toEqual(["z:chan"]);
      expect(Object.keys(state.myReactsByCommentId)).toEqual(["a:chan", "z:chan"]);
    });

    it("does nothing harmful for a claim it has no comments for", () => {
      const state = list(init(), [comment("a")]);
      expect(act(state, ACTIONS.COMMENT_LIST_RESET, { claimId: "nope" }).byId).toEqual(state.byId);
    });
  });
});

describe("comments reducer: one comment and its ancestors", () => {
  it("stores a linked reply with its ancestors, each in its place", () => {
    const started = act(init(), ACTIONS.COMMENT_BY_ID_STARTED);
    expect(started.isLoadingById).toBe(true);
    const state = act(started, ACTIONS.COMMENT_BY_ID_COMPLETED, {
      comment: comment("r2", { parent_id: "r1" }),
      ancestors: [comment("r1", { parent_id: "a" }), comment("a")],
    });
    expect(state.isLoadingById).toBe(false);
    expect(state.repliesByParentId).toEqual({ r1: ["r2"], a: ["r1"] });
    expect(state.topLevelCommentsById[CLAIM]).toEqual(["a"]);
    expect(state.linkedCommentAncestors.r2).toEqual(["r1", "a"]);
    expect(Object.keys(state.commentById).sort()).toEqual(["a", "r1", "r2"]);
  });

  it("stores a pinned top-level comment as pinned, without ancestors", () => {
    const state = act(init(), ACTIONS.COMMENT_BY_ID_COMPLETED, { comment: comment("p", { is_pinned: true }) });
    expect(state.pinnedCommentsById[CLAIM]).toEqual(["p"]);
    expect(state.topLevelCommentsById).toEqual({});
  });

  it("does not change the previous state", () => {
    const start = list(init(), [comment("a")]);
    const before = snapshot(start);
    act(start, ACTIONS.COMMENT_BY_ID_COMPLETED, { comment: comment("b"), ancestors: [] });
    expect(snapshot(start)).toEqual(before);
  });
});

describe("comments reducer: writing", () => {
  it("is commenting from start until it is created or fails", () => {
    const started = act(init(), ACTIONS.COMMENT_CREATE_STARTED);
    expect(started.isCommenting).toBe(true);
    expect(act(started, ACTIONS.COMMENT_CREATE_FAILED).isCommenting).toBe(false);
    expect(create(started, comment("a")).isCommenting).toBe(false);
  });

  it("puts a new top-level comment first and counts it", () => {
    const state = create(list(init(), [comment("a")], { totalItems: 1 }), comment("n"));
    expect(state.topLevelCommentsById[CLAIM]).toEqual(["n", "a"]);
    expect(state.byId[CLAIM]).toEqual(["n", "a"]);
    expect(state.totalCommentsById[CLAIM]).toBe(2);
  });

  it("starts the lists for a claim with no comments fetched yet, without inventing a total", () => {
    const state = create(init(), comment("n"));
    expect(state.topLevelCommentsById[CLAIM]).toEqual(["n"]);
    expect(state.commentsByUri[URI]).toBe(CLAIM);
    expect(state.totalCommentsById).toEqual({});
  });

  it("puts a reply first under its parent and raises the parent's reply count", () => {
    let state = list(init(), [comment("a", { replies: 1 })]);
    state = list(state, [comment("r1", { parent_id: "a" })], { parentId: "a" });
    state = create(state, comment("r2", { parent_id: "a" }));
    expect(state.repliesByParentId.a).toEqual(["r2", "r1"]);
    expect(state.commentById.a.replies).toBe(2);
    expect(state.topLevelCommentsById[CLAIM]).toEqual(["a"]);
  });

  it("counts the first reply to a parent whose count was missing, and takes a reply to an unknown parent", () => {
    const state = create(list(init(), [comment("a")]), comment("r1", { parent_id: "a" }));
    expect(state.commentById.a.replies).toBe(1);
    expect(create(init(), comment("r1", { parent_id: "gone" })).repliesByParentId).toEqual({ gone: ["r1"] });
  });

  it("does not change the previous state, including the parent comment and the lists", () => {
    let start = list(init(), [comment("a", { replies: 1 })]);
    start = list(start, [comment("r1", { parent_id: "a" })], { parentId: "a" });
    const before = snapshot(start);
    const parent = start.commentById.a;
    const next = create(create(start, comment("r2", { parent_id: "a" })), comment("n"));
    expect(snapshot(start)).toEqual(before);
    expect(next.commentById.a).not.toBe(parent);
    expect(next.topLevelCommentsById[CLAIM]).not.toBe(start.topLevelCommentsById[CLAIM]);
    expect(next.repliesByParentId.a).not.toBe(start.repliesByParentId.a);
  });

  describe("editing", () => {
    it("replaces the comment and is no longer commenting", () => {
      const start = act(list(init(), [comment("a")]), ACTIONS.COMMENT_UPDATE_STARTED);
      expect(start.isCommenting).toBe(true);
      const state = act(start, ACTIONS.COMMENT_UPDATE_COMPLETED, { comment: comment("a", { comment: "edited" }) });
      expect(state.commentById.a.comment).toBe("edited");
      expect(state.isCommenting).toBe(false);
    });

    it("is no longer commenting after a failed edit, and adds no misspelled flag", () => {
      const failed = act(act(init(), ACTIONS.COMMENT_UPDATE_STARTED), ACTIONS.COMMENT_UPDATE_FAILED);
      expect(failed.isCommenting).toBe(false);
      expect(Object.keys(failed).sort()).toEqual(Object.keys(init()).sort());
    });
  });

  describe("deleting", () => {
    const threaded = () => {
      let state = list(init(), [comment("a", { replies: 2 }), comment("b")], { totalItems: 4 });
      return list(state, [comment("r1", { parent_id: "a" }), comment("r2", { parent_id: "a" })], {
        parentId: "a",
      });
    };
    const abandon = (state: any, id: string) => act(state, ACTIONS.COMMENT_ABANDON_COMPLETED, { comment_id: id });

    it("removes a reply from its parent and lowers the counts", () => {
      const start = act(threaded(), ACTIONS.COMMENT_ABANDON_STARTED);
      expect(start.isLoading).toBe(true);
      const state = abandon(start, "r1");
      expect(state.isLoading).toBe(false);
      expect(state.commentById.r1).toBeUndefined();
      expect(state.repliesByParentId.a).toEqual(["r2"]);
      expect(state.commentById.a.replies).toBe(1);
      expect(state.byId[CLAIM]).toEqual(["a", "b", "r2"]);
      expect(state.totalCommentsById[CLAIM]).toBe(3);
    });

    it("never takes a count below zero", () => {
      const start = list(init(), [comment("a", { replies: 0 })], { totalItems: 0 });
      const withReply = list(start, [comment("r1", { parent_id: "a" })], { parentId: "a" });
      const state = abandon(withReply, "r1");
      expect(state.commentById.a.replies).toBe(0);
      expect(state.totalCommentsById[CLAIM]).toBe(0);
    });

    it("does not change the previous state", () => {
      const start = threaded();
      const before = snapshot(start);
      abandon(start, "r1");
      abandon(start, "b");
      expect(snapshot(start)).toEqual(before);
    });

    it("does nothing for a comment it does not have, such as one already deleted", () => {
      const start = act(threaded(), ACTIONS.COMMENT_ABANDON_STARTED);
      const state = abandon(start, "nope");
      expect(state.commentById).toEqual(start.commentById);
      expect(state.isLoading).toBe(false);
      expect(abandon(abandon(start, "b"), "b").commentById.b).toBeUndefined();
    });

    it("stops loading when the delete fails", () => {
      const failed = act(act(threaded(), ACTIONS.COMMENT_ABANDON_STARTED), ACTIONS.COMMENT_ABANDON_FAILED);
      expect(failed.isLoading).toBe(false);
      expect(failed.commentById.r1).toBeTruthy();
    });
  });

  describe("pinning", () => {
    const pin = (state: any, c: any, unpin = false) =>
      act(state, ACTIONS.COMMENT_PIN_COMPLETED, { pinnedComment: c, claimId: CLAIM, unpin });
    const start = () => list(init(), [comment("a"), comment("b"), comment("c")]);

    it("moves a comment from the list to the pinned ones", () => {
      const state = pin(start(), comment("b", { is_pinned: true }));
      expect(state.topLevelCommentsById[CLAIM]).toEqual(["a", "c"]);
      expect(state.pinnedCommentsById[CLAIM]).toEqual(["b"]);
      expect(state.commentById.b.is_pinned).toBe(true);
    });

    it("moves it back to the top of the list when unpinned", () => {
      const pinned = pin(start(), comment("b", { is_pinned: true }));
      const state = pin(pinned, comment("b", { is_pinned: false }), true);
      expect(state.pinnedCommentsById[CLAIM]).toEqual([]);
      expect(state.topLevelCommentsById[CLAIM]).toEqual(["b", "a", "c"]);
    });

    it("does not list a comment twice when pinned again", () => {
      const once = pin(start(), comment("b", { is_pinned: true }));
      expect(pin(once, comment("b", { is_pinned: true })).pinnedCommentsById[CLAIM]).toEqual(["b"]);
    });

    it("keeps the comment's own author when the answer names the creator who pinned it", () => {
      const state = pin(
        start(),
        comment("b", {
          is_pinned: true,
          channel_url: "lbry://@creator#ccc",
          channel_name: "@creator",
          channel_id: "ccc",
        })
      );
      expect(state.commentById.b.channel_url).toBe("lbry://@alice#aaa");
      expect(state.commentById.b.channel_name).toBe("@creator");
    });

    it("works for a claim with no lists yet, and changes nothing without a comment", () => {
      const fresh = pin(init(), comment("x", { is_pinned: true }));
      expect(fresh.pinnedCommentsById[CLAIM]).toEqual(["x"]);
      expect(fresh.topLevelCommentsById[CLAIM]).toEqual([]);
      const state = start();
      expect(pin(state, undefined).topLevelCommentsById).toEqual(state.topLevelCommentsById);
    });

    it("does not change the previous state", () => {
      const state = start();
      const before = snapshot(state);
      const pinned = pin(state, comment("b", { is_pinned: true }));
      const pinnedBefore = snapshot(pinned);
      pin(pinned, comment("b"), true);
      expect(snapshot(state)).toEqual(before);
      expect(snapshot(pinned)).toEqual(pinnedBefore);
    });
  });
});

describe("comments reducer: live comments and super chats", () => {
  const receive = (state: any, c: any) =>
    act(state, ACTIONS.COMMENT_RECEIVED, { uri: URI, claimId: CLAIM, comment: c });

  it("puts a received comment first, once", () => {
    let state = receive(init(), comment("a"));
    state = receive(state, comment("b"));
    state = receive(state, comment("b"));
    expect(state.topLevelCommentsById[CLAIM]).toEqual(["b", "a"]);
    expect(state.byId[CLAIM]).toEqual(["b", "a"]);
    expect(state.commentsByUri[URI]).toBe(CLAIM);
  });

  it("keeps super chats ordered by amount, largest first, and adds up the total", () => {
    let state = receive(init(), comment("five", { support_amount: 5 }));
    state = receive(state, comment("ten", { support_amount: 10 }));
    state = receive(state, comment("one", { support_amount: 1 }));
    state = receive(state, comment("seven", { support_amount: 7 }));
    expect(state.superChatsByUri[URI].comments.map((c: any) => c.comment_id)).toEqual(["ten", "seven", "five", "one"]);
    expect(state.superChatsByUri[URI].totalAmount).toBe(23);
  });

  it("leaves the super chats alone for a comment with no support", () => {
    const start = receive(init(), comment("five", { support_amount: 5 }));
    const state = receive(start, comment("plain"));
    expect(state.superChatsByUri[URI].comments).toHaveLength(1);
  });

  it("does not change the previous state's super chats", () => {
    const start = receive(init(), comment("five", { support_amount: 5 }));
    const before = snapshot(start);
    receive(start, comment("ten", { support_amount: 10 }));
    expect(snapshot(start)).toEqual(before);
  });

  it("stores a fetched super chat list per uri", () => {
    const started = act(init(), ACTIONS.COMMENT_SUPER_CHAT_LIST_STARTED);
    expect(started.isLoading).toBe(true);
    const done = act(started, ACTIONS.COMMENT_SUPER_CHAT_LIST_COMPLETED, {
      comments: [comment("a", { support_amount: 3 })],
      totalAmount: 3,
      uri: URI,
    });
    expect(done.superChatsByUri[URI].totalAmount).toBe(3);
    expect(done.isLoading).toBe(false);
    expect(act(started, ACTIONS.COMMENT_SUPER_CHAT_LIST_FAILED).isLoading).toBe(false);
  });
});

describe("comments reducer: reactions", () => {
  const reacts = (data: any, state = init()) => act(state, ACTIONS.COMMENT_REACTION_LIST_COMPLETED, data);

  it("is fetching from start until the list arrives or fails", () => {
    const started = act(init(), ACTIONS.COMMENT_REACTION_LIST_STARTED);
    expect(started.isFetchingReacts).toBe(true);
    expect(act(started, ACTIONS.COMMENT_REACTION_LIST_FAILED).isFetchingReacts).toBe(false);
    expect(reacts({ commentIds: [] }, started).isFetchingReacts).toBe(false);
  });

  it("lists my reactions as the names set to 1, and others' as counts, keyed by comment and channel", () => {
    const state = reacts({
      myReactions: { a: { like: 1, dislike: 0 } },
      othersReactions: { a: { like: 4, dislike: 2 } },
      channelId: "chan",
      commentIds: ["a"],
    });
    expect(state.myReactsByCommentId).toEqual({ "a:chan": ["like"] });
    expect(state.othersReactsByCommentId).toEqual({ "a:chan": { like: 4, dislike: 2 } });
  });

  it("keys by comment alone when there is no channel", () => {
    const state = reacts({ myReactions: { a: { like: 1 } }, othersReactions: { a: { like: 1 } }, commentIds: ["a"] });
    expect(Object.keys(state.myReactsByCommentId)).toEqual(["a"]);
  });

  it("records empty reactions for the comments asked about when none came back", () => {
    const state = reacts({ myReactions: null, othersReactions: undefined, channelId: "chan", commentIds: ["a", "b"] });
    expect(state.myReactsByCommentId).toEqual({ "a:chan": [], "b:chan": [] });
    expect(state.othersReactsByCommentId).toEqual({ "a:chan": {}, "b:chan": {} });
  });

  it("tracks reactions being sent, each once, until they finish or fail", () => {
    let state = act(init(), ACTIONS.COMMENT_REACT_STARTED, "a:like");
    state = act(state, ACTIONS.COMMENT_REACT_STARTED, "a:like");
    state = act(state, ACTIONS.COMMENT_REACT_STARTED, "b:dislike");
    expect(state.pendingCommentReactions).toEqual(["a:like", "b:dislike"]);
    expect(act(state, ACTIONS.COMMENT_REACT_COMPLETED, "a:like").pendingCommentReactions).toEqual(["b:dislike"]);
    expect(act(state, ACTIONS.COMMENT_REACT_FAILED, "b:dislike").pendingCommentReactions).toEqual(["a:like"]);
  });
});

describe("comments reducer: blocking", () => {
  const BOB = "lbry://@bob#bbb";
  const CREATOR = "lbry://@creator#ccc";
  const OTHER = "lbry://@other#ddd";
  const block = (state: any, type: string, blockLevel?: string, creatorUri = CREATOR) =>
    act(state, type, { blockedUri: BOB, creatorUri, blockLevel });

  it("stores the fetched block lists and timeouts", () => {
    const started = act(init(), ACTIONS.COMMENT_MODERATION_BLOCK_LIST_STARTED);
    expect(started.fetchingModerationBlockList).toBe(true);
    const done = act(started, ACTIONS.COMMENT_MODERATION_BLOCK_LIST_COMPLETED, {
      personalBlockList: [BOB],
      adminBlockList: [],
      moderatorBlockList: [BOB],
      moderatorBlockListDelegatorsMap: { [BOB]: [CREATOR] },
      personalTimeoutMap: { [BOB]: { blockedAt: "now" } },
      adminTimeoutMap: {},
      moderatorTimeoutMap: {},
    });
    expect(done).toMatchObject({
      fetchingModerationBlockList: false,
      moderationBlockList: [BOB],
      moderatorBlockList: [BOB],
      moderatorBlockListDelegatorsMap: { [BOB]: [CREATOR] },
    });
    expect(act(started, ACTIONS.COMMENT_MODERATION_BLOCK_LIST_FAILED).fetchingModerationBlockList).toBe(false);
  });

  describe.each([
    ["personal", BLOCK_LEVEL.SELF, "moderationBlockList"],
    ["admin", BLOCK_LEVEL.ADMIN, "adminBlockList"],
    ["with no level given, which is personal", undefined, "moderationBlockList"],
  ])("a %s block", (_name, level, listKey) => {
    it("is under way from start, and on completion is listed and removes the channel's comments", () => {
      let state = list(init(), [
        comment("a"),
        comment("b", { channel_url: BOB }),
        comment("anon", { channel_url: undefined }),
      ]);
      state = block(state, ACTIONS.COMMENT_MODERATION_BLOCK_STARTED, level);
      expect(state.blockingByUri).toEqual({ [BOB]: true });
      state = block(state, ACTIONS.COMMENT_MODERATION_BLOCK_COMPLETE, level);
      expect(state[listKey]).toEqual([BOB]);
      expect(state.blockingByUri).toEqual({});
      expect(Object.keys(state.commentById)).toEqual(["a", "anon"]);
    });

    it("is no longer under way after a failure", () => {
      const started = block(init(), ACTIONS.COMMENT_MODERATION_BLOCK_STARTED, level);
      expect(block(started, ACTIONS.COMMENT_MODERATION_BLOCK_FAILED, level).blockingByUri).toEqual({ [BOB]: false });
    });

    it("unblocks: under way from start, then off the list", () => {
      const blocked = block(init(), ACTIONS.COMMENT_MODERATION_BLOCK_COMPLETE, level);
      const started = block(blocked, ACTIONS.COMMENT_MODERATION_UN_BLOCK_STARTED, level);
      expect(started.unBlockingByUri).toEqual({ [BOB]: true });
      const done = block(started, ACTIONS.COMMENT_MODERATION_UN_BLOCK_COMPLETE, level);
      expect(done[listKey]).toEqual([]);
      expect(done.unBlockingByUri).toEqual({});
      expect(started.unBlockingByUri).toEqual({ [BOB]: true });
      expect(block(started, ACTIONS.COMMENT_MODERATION_UN_BLOCK_FAILED, level).unBlockingByUri).toEqual({
        [BOB]: false,
      });
    });
  });

  describe("a block as moderator for a creator", () => {
    const M = BLOCK_LEVEL.MODERATOR;

    it("is toggling for that creator from start, each creator once", () => {
      let state = block(init(), ACTIONS.COMMENT_MODERATION_BLOCK_STARTED, M);
      state = block(state, ACTIONS.COMMENT_MODERATION_BLOCK_STARTED, M);
      state = block(state, ACTIONS.COMMENT_MODERATION_BLOCK_STARTED, M, OTHER);
      expect(state.togglingForDelegatorMap).toEqual({ [BOB]: [CREATOR, OTHER] });
      expect(state.blockingByUri).toEqual({});
    });

    it("on completion lists the channel once, records the creator, and stops toggling", () => {
      let state = block(init(), ACTIONS.COMMENT_MODERATION_BLOCK_STARTED, M);
      state = block(state, ACTIONS.COMMENT_MODERATION_BLOCK_COMPLETE, M);
      state = block(
        block(state, ACTIONS.COMMENT_MODERATION_BLOCK_STARTED, M, OTHER),
        ACTIONS.COMMENT_MODERATION_BLOCK_COMPLETE,
        M,
        OTHER
      );
      expect(state.moderatorBlockList).toEqual([BOB]);
      expect(state.moderatorBlockListDelegatorsMap).toEqual({ [BOB]: [CREATOR, OTHER] });
      expect(state.togglingForDelegatorMap).toEqual({ [BOB]: [] });
    });

    it("stops toggling for that creator after a failure, to block or to unblock", () => {
      const started = block(
        block(init(), ACTIONS.COMMENT_MODERATION_BLOCK_STARTED, M),
        ACTIONS.COMMENT_MODERATION_UN_BLOCK_STARTED,
        M,
        OTHER
      );
      expect(block(started, ACTIONS.COMMENT_MODERATION_BLOCK_FAILED, M).togglingForDelegatorMap).toEqual({
        [BOB]: [OTHER],
      });
      expect(block(started, ACTIONS.COMMENT_MODERATION_UN_BLOCK_FAILED, M, OTHER).togglingForDelegatorMap).toEqual({
        [BOB]: [CREATOR],
      });
    });

    it("unblocking for one creator takes that creator off the record and stops toggling", () => {
      let state = block(init(), ACTIONS.COMMENT_MODERATION_BLOCK_COMPLETE, M);
      state = block(state, ACTIONS.COMMENT_MODERATION_BLOCK_COMPLETE, M, OTHER);
      state = block(state, ACTIONS.COMMENT_MODERATION_UN_BLOCK_STARTED, M);
      const done = block(state, ACTIONS.COMMENT_MODERATION_UN_BLOCK_COMPLETE, M);
      expect(done.moderatorBlockListDelegatorsMap).toEqual({ [BOB]: [OTHER] });
      expect(done.togglingForDelegatorMap).toEqual({ [BOB]: [] });
    });

    it("does not change the previous state", () => {
      let state = block(init(), ACTIONS.COMMENT_MODERATION_BLOCK_STARTED, M);
      state = block(state, ACTIONS.COMMENT_MODERATION_BLOCK_COMPLETE, M);
      const before = snapshot(state);
      const next = block(state, ACTIONS.COMMENT_MODERATION_BLOCK_STARTED, M, OTHER);
      block(next, ACTIONS.COMMENT_MODERATION_BLOCK_COMPLETE, M, OTHER);
      block(state, ACTIONS.COMMENT_MODERATION_UN_BLOCK_STARTED, M, OTHER);
      block(state, ACTIONS.COMMENT_MODERATION_UN_BLOCK_COMPLETE, M);
      expect(snapshot(state)).toEqual(before);
    });
  });
});

describe("comments reducer: moderators and settings", () => {
  it("stores a channel's moderators by name and id, and an empty list when there are none", () => {
    const started = act(init(), ACTIONS.COMMENT_FETCH_MODERATION_DELEGATES_STARTED);
    expect(started.fetchingModerationDelegates).toBe(true);
    const done = act(started, ACTIONS.COMMENT_FETCH_MODERATION_DELEGATES_COMPLETED, {
      id: "chan",
      delegates: [{ channel_id: "m1", channel_name: "@mod" }],
    });
    expect(done.moderationDelegatesById).toEqual({ chan: [{ channelId: "m1", channelName: "@mod" }] });
    expect(done.fetchingModerationDelegates).toBe(false);
    expect(
      act(done, ACTIONS.COMMENT_FETCH_MODERATION_DELEGATES_COMPLETED, { id: "chan" }).moderationDelegatesById
    ).toEqual({
      chan: [],
    });
    expect(act(started, ACTIONS.COMMENT_FETCH_MODERATION_DELEGATES_FAILED).fetchingModerationDelegates).toBe(false);
  });

  it("is fetching who I moderate for until the answer arrives or fails", () => {
    const started = act(init(), ACTIONS.COMMENT_MODERATION_AM_I_LIST_STARTED);
    expect(started.fetchingModerationDelegators).toBe(true);
    const done = act(started, ACTIONS.COMMENT_MODERATION_AM_I_LIST_COMPLETED, { chan: { global: false } });
    expect(done).toMatchObject({
      fetchingModerationDelegators: false,
      moderationDelegatorsById: { chan: { global: false } },
    });
    expect(act(started, ACTIONS.COMMENT_MODERATION_AM_I_LIST_FAILED).fetchingModerationDelegators).toBe(false);
  });

  describe("creator settings", () => {
    const fetched = (settings: any, partialUpdate = false, state = init()) =>
      act(state, ACTIONS.COMMENT_FETCH_SETTINGS_COMPLETED, { channelId: "chan", settings, partialUpdate });

    it("is fetching from start until they arrive or fail", () => {
      const started = act(init(), ACTIONS.COMMENT_FETCH_SETTINGS_STARTED);
      expect(started.fetchingSettings).toBe(true);
      expect(fetched({}, false, started).fetchingSettings).toBe(false);
      expect(act(started, ACTIONS.COMMENT_FETCH_SETTINGS_FAILED).fetchingSettings).toBe(false);
    });

    it("splits the blocked words into a list, without changing the settings it was handed", () => {
      const settings = { words: "spam,scam", comments_enabled: true };
      const state = fetched(settings);
      expect(state.settingsByChannelId.chan).toEqual({ words: ["spam", "scam"], comments_enabled: true });
      expect(settings.words).toBe("spam,scam");
    });

    it("replaces the settings on a full fetch, and merges on a partial update", () => {
      const start = fetched({ words: "spam", slow_mode_min_gap: 5 });
      expect(fetched({ comments_enabled: false }, false, start).settingsByChannelId.chan).toEqual({
        comments_enabled: false,
      });
      expect(fetched({ comments_enabled: false }, true, start).settingsByChannelId.chan).toEqual({
        words: ["spam"],
        slow_mode_min_gap: 5,
        comments_enabled: false,
      });
    });

    it("stores fetched blocked words per channel, keeping the channel's other settings and the previous state", () => {
      const start = fetched({ comments_enabled: true });
      const started = act(start, ACTIONS.COMMENT_FETCH_BLOCKED_WORDS_STARTED);
      expect(started.fetchingBlockedWords).toBe(true);
      const done = act(started, ACTIONS.COMMENT_FETCH_BLOCKED_WORDS_COMPLETED, { chan: ["spam"], other: ["x"] });
      expect(done.settingsByChannelId).toEqual({
        chan: { comments_enabled: true, words: ["spam"] },
        other: { words: ["x"] },
      });
      expect(done.fetchingBlockedWords).toBe(false);
      expect(start.settingsByChannelId.chan).toEqual({ comments_enabled: true });
      expect(act(started, ACTIONS.COMMENT_FETCH_BLOCKED_WORDS_FAILED).fetchingBlockedWords).toBe(false);
    });
  });
});
