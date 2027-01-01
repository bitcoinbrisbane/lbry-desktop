// claims.ts only needs lbryinc's blacklist selectors; loading the whole of lbryinc pulls in the app.
jest.mock("lbryinc", () => jest.requireActual("../../../../extras/lbryinc/redux/selectors/blacklist"));

import {
  makeSelectDislikeCountForUri,
  makeSelectLikeCountForUri,
  makeSelectMyReactionForUri,
  makeSelectReactionsForUri,
} from "redux/selectors/reactions";

const URI = "lbry://video#abc123";
const ID = "abc123";
const root = (reactions: any, known = true): any => ({
  claims: known ? { byId: { [ID]: { claim_id: ID } }, claimsByUri: { [URI]: ID }, pendingById: {} } : {},
  reactions: { reactionsById: reactions === undefined ? {} : { [ID]: reactions } },
});
const counts = (state: any) => [makeSelectLikeCountForUri(URI)(state), makeSelectDislikeCountForUri(URI)(state)];

describe("reactions selectors", () => {
  it("gives no reactions and zero counts for a claim that is not known", () => {
    const state = root({ my_reactions: { [ID]: { like: 1 } } }, false);
    expect(makeSelectReactionsForUri(URI)(state)).toEqual({});
    expect(makeSelectMyReactionForUri(URI)(state)).toBeUndefined();
    expect(counts(state)).toEqual([0, 0]);
  });

  it("gives zero counts before the claim's reactions have been fetched", () => {
    const state = root(undefined);
    expect(makeSelectMyReactionForUri(URI)(state)).toBeUndefined();
    expect(counts(state)).toEqual([0, 0]);
  });

  it("adds my reaction to everyone else's", () => {
    const state = root({
      my_reactions: { [ID]: { like: 1, dislike: 0 } },
      others_reactions: { [ID]: { like: 10, dislike: 3 } },
    });
    expect(counts(state)).toEqual([11, 3]);
    expect(makeSelectMyReactionForUri(URI)(state)).toBe("like");
  });

  it("says my reaction is a dislike, or nothing when I have not reacted", () => {
    const mine = (my: any) =>
      makeSelectMyReactionForUri(URI)(root({ my_reactions: { [ID]: my }, others_reactions: {} }));
    expect(mine({ like: 0, dislike: 1 })).toBe("dislike");
    expect(mine({ like: 0, dislike: 0 })).toBeUndefined();
    expect(mine({ creator_like: 1 })).toBeUndefined();
  });

  it("treats a null answer as unknown", () => {
    const state = root({ my_reactions: null, others_reactions: null });
    expect(makeSelectMyReactionForUri(URI)(state)).toBeUndefined();
    expect(counts(state)).toEqual([0, 0]);
  });

  it("copes with an answer that leaves this claim out of either map", () => {
    const state = root({ my_reactions: {}, others_reactions: {} });
    expect(makeSelectMyReactionForUri(URI)(state)).toBeUndefined();
    expect(counts(state)).toEqual([0, 0]);
    expect(counts(root({ my_reactions: { [ID]: { like: 1 } }, others_reactions: {} }))).toEqual([1, 0]);
  });
});
