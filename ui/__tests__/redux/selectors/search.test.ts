// claims.ts needs lbryinc's blacklist selectors and search.ts its cost selectors; the whole of lbryinc pulls in the app.
jest.mock("lbryinc", () => ({
  ...jest.requireActual("../../../../extras/lbryinc/redux/selectors/blacklist"),
  ...jest.requireActual("../../../../extras/lbryinc/redux/selectors/cost_info"),
}));
// The homepages are built outside the app; the settings selectors only look codes up in them.
jest.mock("homepages", () => ({ en: {} }), { virtual: true });
jest.mock("lbry", () => ({ __esModule: true, default: { getMediaType: () => "unknown" } }));

import * as S from "redux/selectors/search";
import { getSearchQueryString } from "util/query-params";
import { createNormalizedSearchKey, getRecommendationSearchOptions } from "util/search";

const id = (letter: string) => letter.repeat(40);
const claim = (name: string, letter: string, extra: any = {}) => ({
  claim_id: id(letter),
  name,
  canonical_url: `lbry://${name}#${letter}`,
  permanent_url: `lbry://${name}#${id(letter)}`,
  value: { title: `Title of ${name}`, stream_type: "video" },
  meta: { effective_amount: "1" },
  ...extra,
});
const root = (search: any = {}, claims: any[] = [], extra: any = {}): any => ({
  search: { resultsByQuery: {}, hasReachedMaxResultsLength: {}, ...search },
  claims: {
    byId: Object.fromEntries(claims.map((c) => [c.claim_id, c])),
    claimsByUri: Object.fromEntries(
      claims.flatMap((c) => [c.permanent_url, c.canonical_url, ...(c.uris || [])].map((u) => [u, c.claim_id]))
    ),
    pendingById: {},
    resolvingUris: [],
    ...extra.claims,
  },
  settings: { clientSettings: {} },
  blocked: { blockedChannels: extra.muted || [] },
  content: { history: extra.history || [] },
  costInfo: { byUri: extra.costs || {} },
});
// The key a recommendation search for this claim is stored under. Mature content is off in tests.
const recommendationKey = (source: any) =>
  createNormalizedSearchKey(
    getSearchQueryString(source.value.title, getRecommendationSearchOptions(false, false, source.claim_id))
  );

describe("search selectors", () => {
  describe("results for a query", () => {
    const state = root({
      resultsByQuery: { [createNormalizedSearchKey("cats")]: { uris: ["lbry://cats"] } },
      hasReachedMaxResultsLength: { [createNormalizedSearchKey("cats")]: true },
    });

    it("gives the uris stored for the query, and nothing for one not searched or an empty one", () => {
      expect(S.makeSelectSearchUrisForQuery("cats")(state)).toEqual(["lbry://cats"]);
      expect(S.makeSelectSearchUrisForQuery("dogs")(state)).toBeUndefined();
      expect(S.makeSelectSearchUrisForQuery("")(state)).toBeUndefined();
    });

    it("drops a leading lbry:// from the query", () => {
      expect(S.makeSelectSearchUrisForQuery("lbry://cats")(state)).toEqual(["lbry://cats"]);
      expect(S.makeSelectHasReachedMaxResultsLength("lbry://cats")(state)).toBe(true);
    });

    it("looks up the same key each time it runs again, for a query with more than one slash", () => {
      const key = createNormalizedSearchKey("a b/c");
      const select = S.makeSelectSearchUrisForQuery("a/b/c");
      const first = root({ resultsByQuery: { [key]: { uris: ["one"] } } });
      const second = root({ resultsByQuery: { [key]: { uris: ["two"] } } });
      expect(select(first)).toEqual(["one"]);
      expect(select(second)).toEqual(["two"]);

      const reached = S.makeSelectHasReachedMaxResultsLength("a/b/c");
      expect(reached(root({ hasReachedMaxResultsLength: { [key]: true } }))).toBe(true);
      expect(reached(root({ hasReachedMaxResultsLength: { [key]: true, other: false } }))).toBe(true);
    });
  });

  describe("recommended content", () => {
    const source = claim("source", "a");
    const one = claim("one", "b");
    const two = claim("two", "c");
    const three = claim("three", "d");
    const results = (uris: string[]) => ({
      resultsByQuery: { [recommendationKey(source)]: { uris, recsys: "lighthouse" } },
    });
    const all = [source, one, two, three];
    const urisOf = (...claims: any[]) => claims.map((c) => c.permanent_url);

    it("is nothing for an unknown claim, one without a title or a value, or before the search has run", () => {
      expect(S.selectRecommendedContentForUri(root({}, all), "lbry://unknown#ffff")).toBeUndefined();
      expect(S.selectRecommendedContentForUri(root({}, all), source.permanent_url)).toBeUndefined();
      const untitled = claim("untitled", "e", { value: {} });
      expect(S.selectRecommendedContentForUri(root({}, [untitled]), untitled.permanent_url)).toBeUndefined();
      const noValue = claim("novalue", "f", { value: undefined });
      expect(S.selectRecommendedContentForUri(root({}, [noValue]), noValue.permanent_url)).toBeUndefined();
    });

    it("leaves out the claim itself and results whose claims are not loaded", () => {
      const state = root(results([...urisOf(source, one), "lbry://notloaded#9999", ...urisOf(two)]), all);
      expect(S.selectRecommendedContentForUri(state, source.permanent_url)).toEqual(urisOf(one, two));
    });

    it("leaves out content from muted channels", () => {
      const channel = { canonical_url: "lbry://@loud#9" };
      const muted = claim("muted", "e", { signing_channel: channel });
      const state = root(results(urisOf(one, muted)), [...all, muted], { muted: ["lbry://@loud#9"] });
      expect(S.selectRecommendedContentForUri(state, source.permanent_url)).toEqual(urisOf(one));
    });

    it("moves the first free, playable, unwatched result to the front, swapping it with the first", () => {
      const paid = one;
      const watched = two;
      const next = three;
      const state = root(results(urisOf(paid, watched, next)), all, {
        costs: {
          [paid.permanent_url]: { cost: 5 },
          [watched.permanent_url]: { cost: 0 },
          [next.permanent_url]: { cost: 0 },
        },
        history: [{ uri: watched.permanent_url }],
      });
      expect(S.selectRecommendedContentForUri(state, source.permanent_url)).toEqual(urisOf(next, watched, paid));
    });

    it("keeps the order when nothing qualifies to play next", () => {
      const state = root(results(urisOf(one, two)), all);
      expect(S.selectRecommendedContentForUri(state, source.permanent_url)).toEqual(urisOf(one, two));
    });

    it("says what powered the recommendations, or the search key while they have not arrived", () => {
      const select = S.makeSelectRecommendedRecsysIdForClaimId(source.claim_id);
      expect(select(root(results(urisOf(one)), all))).toBe("lighthouse");
      expect(S.makeSelectRecommendedRecsysIdForClaimId(source.claim_id)(root({}, all))).toBe(recommendationKey(source));
      expect(S.makeSelectRecommendedRecsysIdForClaimId("unknown")(root({}, all))).toBeUndefined();
    });
  });

  describe("winning uri for a query", () => {
    const stream = (extra: any = {}) => claim("cats", "a", { uris: ["lbry://cats"], ...extra });
    const channel = (extra: any = {}) => claim("@cats", "b", { uris: ["lbry://@cats"], ...extra });
    const winner = (claims: any[], extra: any = {}) => S.makeSelectWinningUriForQuery("cats")(root({}, claims, extra));
    const mature = { value: { tags: ["mature"] } };

    it("is nothing when neither the name nor the channel of that name exists", () => {
      expect(winner([])).toBeUndefined();
    });

    it("is whichever of the two exists", () => {
      expect(winner([stream()])).toBe("lbry://cats#a");
      expect(winner([channel()])).toBe("lbry://@cats#b");
    });

    it("is the one with the larger effective amount when both exist", () => {
      expect(winner([stream({ meta: { effective_amount: "5" } }), channel({ meta: { effective_amount: "2" } })])).toBe(
        "lbry://cats#a"
      );
      expect(winner([stream({ meta: { effective_amount: "2" } }), channel({ meta: { effective_amount: "5" } })])).toBe(
        "lbry://@cats#b"
      );
    });

    it("compares amounts as numbers, not as text", () => {
      expect(winner([stream({ meta: { effective_amount: "10" } }), channel({ meta: { effective_amount: "9" } })])).toBe(
        "lbry://cats#a"
      );
    });

    it("hides a mature winner while mature content is off, falling back to the other when it is not mature", () => {
      expect(winner([stream(mature)])).toBeUndefined();
      expect(winner([stream({ ...mature, meta: { effective_amount: "9" } }), channel()])).toBe("lbry://@cats#b");
      expect(winner([stream(mature), channel(mature)])).toBeUndefined();
    });

    it("is my pending claim when it outbids both", () => {
      const pending = {
        claim_id: id("e"),
        normalized_name: "cats",
        amount: 50,
        permanent_url: `lbry://cats#${id("e")}`,
      };
      const claims = [stream({ meta: { effective_amount: "5" } }), channel({ meta: { effective_amount: "2" } })];
      expect(winner(claims, { claims: { pendingById: { [pending.claim_id]: pending } } })).toBe(pending.permanent_url);
      const small = { ...pending, amount: 3 };
      expect(winner(claims, { claims: { pendingById: { [small.claim_id]: small } } })).toBe("lbry://cats#a");
    });

    it("is resolving while either the name or the channel of that name is being resolved", () => {
      const resolving = (resolvingUris: string[], query = "cats") =>
        S.selectIsResolvingWinningUri(root({}, [], { claims: { resolvingUris } }), query);
      expect(resolving([])).toBe(false);
      expect(resolving(["lbry://cats"])).toBe(true);
      expect(resolving(["lbry://@cats"])).toBe(true);
      expect(resolving(["lbry://@cats"], "@cats")).toBe(true);
      expect(resolving(["lbry://@@cats"], "@cats")).toBe(false);
    });
  });

  it("gives a claim's canonical url by id, else its permanent url, else null", () => {
    const full = claim("one", "a");
    const permanentOnly = claim("two", "b", { canonical_url: undefined });
    const state = root({}, [full, permanentOnly]);
    expect(S.makeSelectUrlForClaimId(full.claim_id)(state)).toBe(full.canonical_url);
    expect(S.makeSelectUrlForClaimId(permanentOnly.claim_id)(state)).toBe(permanentOnly.permanent_url);
    expect(S.makeSelectUrlForClaimId("unknown")(state)).toBeNull();
  });
});
