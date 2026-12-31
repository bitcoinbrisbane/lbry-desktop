import * as ACTIONS from "constants/action_types";
import * as COLS from "constants/collections";
import { collectionsReducer as reducer } from "redux/reducers/collections";

const init = (): any => reducer(undefined, { type: "@@INIT" });
const act = (state: any, type: string, data: any = {}): any => reducer(state, { type, data });
const list = (id: string, extra: any = {}) => ({
  id,
  name: `List ${id}`,
  items: ["lbry://a"],
  updatedAt: 100,
  type: COLS.COL_TYPE_PLAYLIST,
  ...extra,
});
const withNew = (id = "local1", from = init()) => act(from, ACTIONS.COLLECTION_NEW, { entry: list(id) });

describe("collections reducer", () => {
  it("starts with empty Watch Later and Favorites lists", () => {
    const state = init();
    expect(state.builtin.watchlater.items).toEqual([]);
    expect(state.builtin.favorites.items).toEqual([]);
    expect(state.unpublished).toEqual({});
  });

  it("adds a new private list and makes it the last used", () => {
    const state = withNew();
    expect(state.unpublished.local1).toEqual(list("local1"));
    expect(state.lastUsedCollection).toBe("local1");
  });

  it("gives a new list no items when none are passed", () => {
    const state = act(init(), ACTIONS.COLLECTION_NEW, { entry: { id: "local2", name: "Empty" } });
    expect(state.unpublished.local2.items).toEqual([]);
  });

  describe("COLLECTION_DELETE", () => {
    it("deletes from the named group", () => {
      const state = act(withNew(), ACTIONS.COLLECTION_DELETE, { id: "local1", collectionKey: "unpublished" });
      expect(state.unpublished).toEqual({});
    });

    it("without a group, deletes the edit first and keeps the resolved list", () => {
      const start = { ...init(), edited: { c1: list("c1") }, resolved: { c1: list("c1") } };
      const state = act(start, ACTIONS.COLLECTION_DELETE, { id: "c1" });
      expect(state.edited).toEqual({});
      expect(state.resolved.c1).toBeTruthy();
    });

    it("without a group, finds a private or pending list", () => {
      expect(act(withNew(), ACTIONS.COLLECTION_DELETE, { id: "local1" }).unpublished).toEqual({});
      const pending = { ...init(), pending: { c1: list("c1") } };
      expect(act(pending, ACTIONS.COLLECTION_DELETE, { id: "c1" }).pending).toEqual({});
    });

    it("forgets the last used list only when that is the one deleted", () => {
      const two = withNew("local2", withNew("local1"));
      expect(act(two, ACTIONS.COLLECTION_DELETE, { id: "local2" }).lastUsedCollection).toBeUndefined();
      expect(act(two, ACTIONS.COLLECTION_DELETE, { id: "local1" }).lastUsedCollection).toBe("local2");
    });

    it("leaves the lists alone for an id it does not have, and does not change the previous state", () => {
      const start = withNew();
      const before = JSON.parse(JSON.stringify(start));
      const state = act(start, ACTIONS.COLLECTION_DELETE, { id: "nope" });
      expect(state.unpublished).toEqual(start.unpublished);
      act(start, ACTIONS.COLLECTION_DELETE, { id: "local1" });
      expect(JSON.parse(JSON.stringify(start))).toEqual(before);
    });
  });

  describe("COLLECTION_PENDING", () => {
    it("moves a private list being published to pending under its claim id", () => {
      const state = act(withNew(), ACTIONS.COLLECTION_PENDING, { localId: "local1", claimId: "c1" });
      expect(state.unpublished).toEqual({});
      expect(state.pending.c1).toEqual(list("local1"));
      expect(state.lastUsedCollection).toBe("c1");
    });

    it("moves an edit being published to pending, and falls back to the resolved list", () => {
      const edited = { ...init(), edited: { c1: list("c1", { name: "Edited" }) }, resolved: { c1: list("c1") } };
      const state = act(edited, ACTIONS.COLLECTION_PENDING, { claimId: "c1" });
      expect(state.pending.c1.name).toBe("Edited");
      expect(state.edited).toEqual({});

      const onlyResolved = { ...init(), resolved: { c1: list("c1") } };
      expect(act(onlyResolved, ACTIONS.COLLECTION_PENDING, { claimId: "c1" }).pending.c1).toEqual(list("c1"));
    });
  });

  describe("COLLECTION_EDIT", () => {
    it("replaces a built-in list in place and keeps the other", () => {
      const state = act(init(), ACTIONS.COLLECTION_EDIT, {
        id: COLS.WATCH_LATER_ID,
        collectionKey: "builtin",
        collection: list(COLS.WATCH_LATER_ID, { items: ["lbry://a", "lbry://b"] }),
      });
      expect(state.builtin.watchlater.items).toEqual(["lbry://a", "lbry://b"]);
      expect(state.builtin.favorites.items).toEqual([]);
      expect(state.lastUsedCollection).toBe(COLS.WATCH_LATER_ID);
    });

    it("stores an edit of a published list under edited, leaving the resolved one", () => {
      const start = { ...init(), resolved: { c1: list("c1") } };
      const state = act(start, ACTIONS.COLLECTION_EDIT, {
        id: "c1",
        collectionKey: "edited",
        collection: list("c1", { name: "Renamed" }),
      });
      expect(state.edited.c1.name).toBe("Renamed");
      expect(state.resolved.c1.name).toBe("List c1");
    });

    it("otherwise replaces the private list", () => {
      const state = act(withNew(), ACTIONS.COLLECTION_EDIT, {
        id: "local1",
        collectionKey: "unpublished",
        collection: list("local1", { name: "Renamed" }),
      });
      expect(state.unpublished.local1.name).toBe("Renamed");
    });
  });

  describe("resolving", () => {
    const resolving = (ids: string[], from = init()) => act(from, ACTIONS.COLLECTION_ITEMS_RESOLVE_STARTED, { ids });

    it("marks each id as resolving and clears an earlier error", () => {
      const state = resolving(["c1", "c2"], act(init(), ACTIONS.COLLECTION_ERROR, { message: "Old" }));
      expect(state.isResolvingCollectionById).toEqual({ c1: true, c2: true });
      expect(state.error).toBe("");
    });

    it("stores the resolved lists and stops resolving them and the ones that failed", () => {
      const state = act(resolving(["c1", "c2", "c3"]), ACTIONS.COLLECTION_ITEMS_RESOLVE_COMPLETED, {
        resolvedCollections: { c1: list("c1") },
        failedCollectionIds: ["c2"],
      });
      expect(state.resolved).toEqual({ c1: list("c1") });
      expect(state.isResolvingCollectionById).toEqual({ c3: true });
    });

    it("drops a pending list once it resolves", () => {
      const start = { ...init(), pending: { c1: list("c1") } };
      const state = act(start, ACTIONS.COLLECTION_ITEMS_RESOLVE_COMPLETED, {
        resolvedCollections: { c1: list("c1") },
        failedCollectionIds: [],
      });
      expect(state.pending).toEqual({});
    });

    it("drops a local edit only when the resolved list is newer", () => {
      const start = {
        ...init(),
        edited: { old: list("old", { updatedAt: 50 }), fresh: list("fresh", { updatedAt: 500 }) },
      };
      const state = act(start, ACTIONS.COLLECTION_ITEMS_RESOLVE_COMPLETED, {
        resolvedCollections: { old: list("old", { updatedAt: 100 }), fresh: list("fresh", { updatedAt: 100 }) },
        failedCollectionIds: [],
      });
      expect(Object.keys(state.edited)).toEqual(["fresh"]);
    });

    it("takes a result with nothing resolved", () => {
      const state = act(resolving(["c1"]), ACTIONS.COLLECTION_ITEMS_RESOLVE_COMPLETED, {
        resolvedCollections: {},
        failedCollectionIds: ["c1"],
      });
      expect(state.resolved).toEqual({});
      expect(state.isResolvingCollectionById).toEqual({});
    });

    it("on failure stops resolving those ids and records the message", () => {
      const state = act(resolving(["c1", "c2"]), ACTIONS.COLLECTION_ITEMS_RESOLVE_FAILED, {
        ids: ["c1"],
        message: "Timed out",
      });
      expect(state.isResolvingCollectionById).toEqual({ c2: true });
      expect(state.error).toBe("Timed out");
    });
  });

  describe("SYNC_STATE_POPULATE", () => {
    it("takes the synced lists", () => {
      const state = act(withNew(), ACTIONS.SYNC_STATE_POPULATE, {
        unpublishedCollections: { s1: list("s1") },
        editedCollections: { c1: list("c1") },
        builtinCollections: { watchlater: list("watchlater"), favorites: list("favorites") },
        savedCollections: ["c9"],
      });
      expect(Object.keys(state.unpublished)).toEqual(["s1"]);
      expect(Object.keys(state.edited)).toEqual(["c1"]);
      expect(state.builtin.watchlater.items).toEqual(["lbry://a"]);
      expect(state.saved).toEqual(["c9"]);
    });

    it("keeps what it has for anything the sync leaves out or sends as null", () => {
      const start = withNew();
      const state = act(start, ACTIONS.SYNC_STATE_POPULATE, { unpublishedCollections: null });
      expect(state.unpublished).toBe(start.unpublished);
      expect(state.builtin).toBe(start.builtin);
      expect(state.edited).toBe(start.edited);
      expect(state.saved).toBe(start.saved);
    });
  });

  it("records an error message", () => {
    expect(act(init(), ACTIONS.COLLECTION_ERROR, { message: "Bad list" }).error).toBe("Bad list");
  });
});
