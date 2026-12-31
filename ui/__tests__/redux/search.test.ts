import * as ACTIONS from "constants/action_types";
import * as SETTINGS from "constants/settings";
import { SEARCH_OPTIONS } from "constants/search";
import reducer from "redux/reducers/search";

const init = () => reducer(undefined, { type: "@@INIT" });
const act = (state: any, type: string, data: any = {}) => reducer(state, { type, data });
const success = (state: any, data: any) => act(state, ACTIONS.SEARCH_SUCCESS, { size: 20, ...data });

describe("search reducer", () => {
  it("marks a search as running, and as finished when it succeeds or fails", () => {
    const started = act(init(), ACTIONS.SEARCH_START);
    expect(started.searching).toBe(true);
    expect(act(started, ACTIONS.SEARCH_FAIL).searching).toBe(false);
    expect(success(started, { query: "s=cats", uris: ["a"], from: 0 }).searching).toBe(false);
  });

  it("keeps a failed search's earlier results", () => {
    const first = success(init(), { query: "s=cats", uris: ["a"], from: 0 });
    const failed = act(act(first, ACTIONS.SEARCH_START), ACTIONS.SEARCH_FAIL);
    expect(failed.resultsByQuery).toBe(first.resultsByQuery);
  });

  describe("SEARCH_SUCCESS", () => {
    it("stores results under the query without its page offset", () => {
      const state = success(init(), { query: "s=cats&from=0&size=20", uris: ["a", "b"], from: 0, recsys: "r1" });
      expect(state.resultsByQuery).toEqual({ "s=cats&size=20": { uris: ["a", "b"], recsys: "r1" } });
    });

    it("adds a later page to the pages already held, without repeating a uri", () => {
      let state = success(init(), { query: "s=cats&from=0", uris: ["a", "b"], from: 0 });
      state = success(state, { query: "s=cats&from=20", uris: ["b", "c"], from: 20 });
      expect(state.resultsByQuery["s=cats"].uris).toEqual(["a", "b", "c"]);
    });

    it("replaces the results when the first page is fetched again", () => {
      let state = success(init(), { query: "s=cats&from=0", uris: ["a", "b"], from: 0 });
      state = success(state, { query: "s=cats&from=0", uris: ["z"], from: 0 });
      expect(state.resultsByQuery["s=cats"].uris).toEqual(["z"]);
    });

    it("keeps other queries' results, and does not change the previous state", () => {
      const first = success(init(), { query: "s=cats", uris: ["a"], from: 0 });
      const before = JSON.parse(JSON.stringify(first));
      const second = success(first, { query: "s=dogs", uris: ["d"], from: 0 });
      expect(Object.keys(second.resultsByQuery)).toEqual(["s=cats", "s=dogs"]);
      expect(first).toEqual(before);
    });

    it("takes the server's word on whether there is another page", () => {
      const more = success(init(), { query: "s=cats", uris: ["a"], from: 0, hasNextPage: true });
      expect(more.hasReachedMaxResultsLength["s=cats"]).toBe(false);
      const full = Array.from({ length: 20 }, (_, i) => `u${i}`);
      const last = success(init(), { query: "s=cats", uris: full, from: 0, hasNextPage: false });
      expect(last.hasReachedMaxResultsLength["s=cats"]).toBe(true);
    });

    it("otherwise treats a page shorter than the page size as the last", () => {
      const short = success(init(), { query: "s=cats", uris: ["a"], from: 0 });
      expect(short.hasReachedMaxResultsLength["s=cats"]).toBe(true);
      const full = Array.from({ length: 20 }, (_, i) => `u${i}`);
      expect(success(init(), { query: "s=cats", uris: full, from: 0 }).hasReachedMaxResultsLength["s=cats"]).toBe(
        false
      );
    });
  });

  it("merges changed options into the ones already set", () => {
    const state = act(init(), ACTIONS.UPDATE_SEARCH_OPTIONS, { [SEARCH_OPTIONS.MEDIA_AUDIO]: false });
    expect(state.options[SEARCH_OPTIONS.MEDIA_AUDIO]).toBe(false);
    expect(state.options[SEARCH_OPTIONS.RESULT_COUNT]).toBe(init().options[SEARCH_OPTIONS.RESULT_COUNT]);
  });

  it("holds the results for a mention separately from search results", () => {
    const state = act(init(), ACTIONS.SET_MENTION_SEARCH_RESULTS, { query: "@al", uris: ["lbry://@alice"] });
    expect(state.results).toEqual(["lbry://@alice"]);
    expect(state.mentionQuery).toBe("@al");
    expect(state.resultsByQuery).toEqual({});
  });

  describe("when a setting changes", () => {
    const held = () => success(init(), { query: "s=cats", uris: ["a"], from: 0 });

    it("drops cached results when the search server changes", () => {
      for (const key of [SETTINGS.SEARCH_PROVIDER, SETTINGS.LBRY_SEARCH_URL]) {
        const state = act(held(), ACTIONS.CLIENT_SETTING_CHANGED, { key });
        expect(state.resultsByQuery).toEqual({});
        expect(state.hasReachedMaxResultsLength).toEqual({});
      }
    });

    it("returns the same state for any other setting", () => {
      const state = held();
      expect(act(state, ACTIONS.CLIENT_SETTING_CHANGED, { key: SETTINGS.THEME })).toBe(state);
    });
  });
});
