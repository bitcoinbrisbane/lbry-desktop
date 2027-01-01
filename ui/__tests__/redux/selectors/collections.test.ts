// claims.ts only needs lbryinc's blacklist selectors; loading the whole of lbryinc pulls in the app.
jest.mock("lbryinc", () => jest.requireActual("../../../../extras/lbryinc/redux/selectors/blacklist"));

import * as S from "redux/selectors/collections";

const id = (letter: string) => letter.repeat(40);
const url = (letter: string) => `lbry://item-${letter}#${id(letter)}`;
const list = (listId: string, letters: string, extra: any = {}) => ({
  id: listId,
  name: `List ${listId}`,
  type: "playlist",
  items: letters.split("").map(url),
  ...extra,
});
const claim = (letter: string, streamType: string | null = "video") => ({
  claim_id: id(letter),
  name: `item-${letter}`,
  permanent_url: url(letter),
  value: streamType ? { stream_type: streamType } : {},
});
// Every item has a claim, a video unless it is named in `unplayable`.
const root = (collections: any = {}, options: any = {}): any => {
  const letters = "abcdefgh".split("");
  const unplayable = options.unplayable || "";
  const claims = letters.map((l) => claim(l, unplayable.includes(l) ? null : "video"));
  return {
    collections: {
      builtin: {},
      resolved: {},
      unpublished: {},
      edited: {},
      pending: {},
      saved: [],
      isResolvingCollectionById: {},
      ...collections,
    },
    claims: {
      byId: Object.fromEntries(claims.map((c) => [c.claim_id, c])),
      claimsByUri: Object.fromEntries(claims.map((c) => [c.permanent_url, c.claim_id])),
      pendingById: {},
      myCollectionClaims: options.myIds === undefined ? [] : options.myIds,
    },
    content: { shuffleList: options.shuffle, loopList: options.loop },
  };
};

describe("collections selectors", () => {
  describe("finding a collection", () => {
    it("looks in builtin, then unpublished, edited, pending and resolved", () => {
      const everywhere = (keys: string[]) =>
        root(Object.fromEntries(keys.map((key) => [key, { x: list("x", "a", { name: key }) }])));
      const name = (keys: string[]) => S.makeSelectNameForCollectionId("x")(everywhere(keys));
      expect(name(["resolved", "pending", "edited", "unpublished", "builtin"])).toBe("builtin");
      expect(name(["resolved", "pending", "edited", "unpublished"])).toBe("unpublished");
      expect(name(["resolved", "pending", "edited"])).toBe("edited");
      expect(name(["resolved", "pending"])).toBe("pending");
      expect(name(["resolved"])).toBe("resolved");
      expect(name([])).toBe("");
    });

    it("gives its urls, the claim ids in them, and whether a url is in it", () => {
      const state = root({ unpublished: { x: list("x", "ab") } });
      expect(S.makeSelectUrlsForCollectionId("x")(state)).toEqual([url("a"), url("b")]);
      expect(S.makeSelectClaimIdsForCollectionId("x")(state)).toEqual([id("a"), id("b")]);
      expect(S.makeSelectCollectionForIdHasClaimUrl("x", url("b"))(state)).toBe(true);
      expect(S.makeSelectCollectionForIdHasClaimUrl("x", url("c"))(state)).toBe(false);
      expect(S.makeSelectUrlsForCollectionId("nope")(state)).toBeUndefined();
      expect(S.makeSelectClaimIdsForCollectionId("nope")(state)).toEqual([]);
    });

    it("counts its items, preferring the count it was published with, and gives null for none", () => {
      expect(S.makeSelectCountForCollectionId("x")(root({ unpublished: { x: list("x", "abc") } }))).toBe(3);
      expect(S.makeSelectCountForCollectionId("x")(root({ resolved: { x: list("x", "a", { itemCount: 40 }) } }))).toBe(
        40
      );
      expect(S.makeSelectCountForCollectionId("x")(root({ resolved: { x: list("x", "", { itemCount: 0 }) } }))).toBe(0);
      expect(S.makeSelectCountForCollectionId("nope")(root())).toBeNull();
    });

    it("says whether a url is in any of my lists", () => {
      const state = root({
        builtin: { watchlater: list("watchlater", "a") },
        unpublished: { x: list("x", "b") },
        resolved: { theirs: list("theirs", "c") },
        pending: { broken: { id: "broken" } },
      });
      expect(S.makeSelectClaimUrlInCollection(url("a"))(state)).toBe(true);
      expect(S.makeSelectClaimUrlInCollection(url("b"))(state)).toBe(true);
      expect(S.makeSelectClaimUrlInCollection(url("c"))(state)).toBe(false);
    });
  });

  describe("which collections are mine", () => {
    it("is mine when published by me, unpublished or builtin", () => {
      const state = root(
        { unpublished: { local: list("local", "a") }, builtin: { watchlater: list("watchlater", "a") } },
        { myIds: ["published"] }
      );
      for (const mine of ["published", "local", "watchlater"]) {
        expect(S.makeSelectCollectionIsMine(mine)(state)).toBe(true);
      }
      expect(S.makeSelectCollectionIsMine("theirs")(state)).toBe(false);
    });

    it("copes with my collection ids not being loaded", () => {
      const state = root({ resolved: { a: list("a", "a") }, pending: { p: list("p", "b") } }, { myIds: null });
      expect(S.makeSelectCollectionIsMine("a")(state)).toBe(false);
      expect(Object.keys(S.selectMyPublishedCollections(state))).toEqual(["p"]);
    });

    it("lists my published ones: resolved and mine, with pending and edited versions laid over them", () => {
      const state = root(
        {
          resolved: {
            mine: list("mine", "a"),
            theirs: list("theirs", "b"),
            changing: list("changing", "c", { name: "old" }),
          },
          pending: { changing: list("changing", "cd", { name: "pending" }), fresh: list("fresh", "e") },
          edited: { mine: list("mine", "ab", { name: "edited" }) },
        },
        { myIds: ["mine", "changing"] }
      );
      const published = S.selectMyPublishedCollections(state);
      expect(Object.keys(published).sort()).toEqual(["changing", "fresh", "mine"]);
      expect(published.changing.name).toBe("pending");
      expect(published.mine.name).toBe("edited");
      expect(S.makeSelectMyPublishedCollectionForId("theirs")(state)).toBeUndefined();
    });

    it("splits my published ones into playlists and mixed collections", () => {
      const state = root(
        { resolved: { p: list("p", "a"), m: list("m", "b", { type: "collection" }) } },
        { myIds: ["p", "m"] }
      );
      expect(Object.keys(S.selectMyPublishedPlaylistCollections(state))).toEqual(["p"]);
      expect(Object.keys(S.selectMyPublishedMixedCollections(state))).toEqual(["m"]);
    });
  });

  describe("moving through a list", () => {
    const lists = { unpublished: { x: list("x", "abcd") } };
    const shuffle = { collectionId: "x", newUrls: ["d", "b", "a", "c"].map(url) };
    const loop = { collectionId: "x", loop: true };
    const next = (from: string, options: any = {}) =>
      S.makeSelectNextUrlForCollectionAndUrl("x", url(from))(root(lists, options));
    const previous = (from: string, options: any = {}) =>
      S.makeSelectPreviousUrlForCollectionAndUrl("x", url(from))(root(lists, options));

    it("gives the position of a url, or null when it is not in the list", () => {
      expect(S.makeSelectIndexForUrlInCollection(url("c"), "x")(root(lists))).toBe(2);
      expect(S.makeSelectIndexForUrlInCollection(url("h"), "x")(root(lists))).toBeNull();
      expect(S.makeSelectIndexForUrlInCollection("lbry://unknown#9", "x")(root(lists))).toBeNull();
      expect(S.makeSelectIndexForUrlInCollection(url("a"), "nope")(root(lists))).toBeNull();
    });

    it("uses the shuffled order for that list unless told to ignore it", () => {
      expect(S.makeSelectIndexForUrlInCollection(url("a"), "x")(root(lists, { shuffle }))).toBe(2);
      expect(S.makeSelectIndexForUrlInCollection(url("a"), "x", true)(root(lists, { shuffle }))).toBe(0);
      const otherList = { collectionId: "y", newUrls: [url("d")] };
      expect(S.makeSelectIndexForUrlInCollection(url("a"), "x")(root(lists, { shuffle: otherList }))).toBe(0);
    });

    it("steps forward and back, stopping at the ends", () => {
      expect(next("a")).toBe(url("b"));
      expect(next("d")).toBeNull();
      expect(previous("b")).toBe(url("a"));
      expect(previous("a")).toBeNull();
      expect(next("h")).toBeNull();
    });

    it("wraps round at the ends when the list is on loop", () => {
      expect(next("d", { loop })).toBe(url("a"));
      expect(previous("a", { loop })).toBe(url("d"));
      expect(next("d", { loop: { collectionId: "other", loop: true } })).toBeNull();
    });

    it("follows the shuffled order", () => {
      expect(next("d", { shuffle })).toBe(url("b"));
      expect(previous("a", { shuffle })).toBe(url("b"));
      expect(next("c", { shuffle })).toBeNull();
    });

    describe("to the next or previous playable item", () => {
      const nextPlayable = (from: string, options: any = {}) =>
        S.makeSelectNextPlayableUrlFromCollectionAndUrl("x", url(from))(root(lists, options));
      const previousPlayable = (from: string, options: any = {}) =>
        S.makeSelectPrevPlayableUrlFromCollectionAndUrl("x", url(from))(root(lists, options));

      it("skips items that cannot be played", () => {
        expect(nextPlayable("a", { unplayable: "bc" })).toBe(url("d"));
        expect(previousPlayable("d", { unplayable: "bc" })).toBe(url("a"));
      });

      it("gives null when nothing playable is left in that direction", () => {
        expect(nextPlayable("b", { unplayable: "cd" })).toBeNull();
        expect(previousPlayable("c", { unplayable: "ab" })).toBeNull();
        expect(nextPlayable("d")).toBeNull();
      });

      it("wraps round on loop to find one", () => {
        expect(nextPlayable("c", { unplayable: "d", loop })).toBe(url("a"));
        expect(previousPlayable("b", { unplayable: "a", loop })).toBe(url("d"));
      });

      it("gives null, and does not go round for ever, when the list is on loop and nothing in it can be played", () => {
        expect(nextPlayable("a", { unplayable: "abcd", loop })).toBeNull();
        expect(previousPlayable("a", { unplayable: "abcd", loop })).toBeNull();
      });
    });
  });

  it("reads one collection from each place, and whether it is resolving", () => {
    const state = root({
      edited: { e: list("e", "a") },
      pending: { p: list("p", "a") },
      resolved: { r: list("r", "a") },
      unpublished: { u: list("u", "a") },
      isResolvingCollectionById: { r: true },
    });
    expect(S.makeSelectEditedCollectionForId("e")(state).id).toBe("e");
    expect(S.makeSelectPendingCollectionForId("p")(state).id).toBe("p");
    expect(S.makeSelectPublishedCollectionForId("r")(state).id).toBe("r");
    expect(S.makeSelectUnpublishedCollectionForId("u")(state).id).toBe("u");
    expect(S.makeSelectIsResolvingCollectionForId("r")(state)).toBe(true);
    expect(S.makeSelectIsResolvingCollectionForId("u")(state)).toBeUndefined();
  });
});
