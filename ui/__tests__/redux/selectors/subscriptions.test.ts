// claims.ts only needs lbryinc's blacklist selectors; loading the whole of lbryinc pulls in the app.
jest.mock("lbryinc", () => jest.requireActual("../../../../extras/lbryinc/redux/selectors/blacklist"));

import { SUGGESTED_FEATURED, SUGGESTED_TOP_SUBSCRIBED } from "constants/subscriptions";
import {
  makeSelectChannelInSubscriptions,
  selectSubscriptionUris,
  selectSubscriptions,
  selectSubscriptionsBeingFetched,
  selectSuggestedChannels,
} from "redux/selectors/subscriptions";

const sub = (name: string) => ({ channelName: `@${name}`, uri: `lbry://@${name}#${name}1` });
const root = (subscriptions: any, extra: any = {}, claims: any = {}): any => ({
  subscriptions: { subscriptions, ...extra },
  claims,
});

describe("subscriptions selectors", () => {
  it("lists subscriptions by channel name", () => {
    const state = root([sub("zoe"), sub("alice"), sub("mia")]);
    expect(selectSubscriptions(state).map((s: any) => s.channelName)).toEqual(["@alice", "@mia", "@zoe"]);
    expect(selectSubscriptionUris(state)).toEqual(["lbry://@alice#alice1", "lbry://@mia#mia1", "lbry://@zoe#zoe1"]);
  });

  it("does not reorder the stored list", () => {
    const stored = [sub("zoe"), sub("alice")];
    selectSubscriptions(root(stored));
    expect(stored.map((s) => s.channelName)).toEqual(["@zoe", "@alice"]);
  });

  it("gives the same list object until the subscriptions change", () => {
    const stored = [sub("zoe"), sub("alice")];
    const first = selectSubscriptions(root(stored));
    expect(selectSubscriptions(root(stored, { loading: true }))).toBe(first);
    expect(selectSubscriptions(root([...stored, sub("bob")]))).not.toBe(first);
  });

  it("says whether a channel is subscribed to", () => {
    const state = root([sub("alice")]);
    expect(makeSelectChannelInSubscriptions("lbry://@alice#alice1")(state)).toBe(true);
    expect(makeSelectChannelInSubscriptions("lbry://@bob#bob1")(state)).toBe(false);
  });

  describe("suggested channels", () => {
    const suggested = {
      [SUGGESTED_TOP_SUBSCRIBED]: { "@alice": "@alice#alice1", "@bob": "@bob#bob1" },
      [SUGGESTED_FEATURED]: { "Bob, featured": "@bob#bob1", "Carol, featured": "@carol#carol1" },
    };

    it("is null before suggestions have been fetched", () => {
      expect(selectSuggestedChannels(root([], {}))).toBeNull();
    });

    it("joins top and featured, each channel once, keeping the top label", () => {
      expect(selectSuggestedChannels(root([], { suggested }))).toEqual([
        { uri: "@alice#alice1", label: "@alice" },
        { uri: "@bob#bob1", label: "@bob" },
        { uri: "@carol#carol1", label: "Carol, featured" },
      ]);
    });

    it("leaves out channels already subscribed to", () => {
      const result = selectSuggestedChannels(root([sub("alice")], { suggested }));
      expect(result.map((s: any) => s.uri)).toEqual(["@bob#bob1", "@carol#carol1"]);
    });
  });

  it("maps the subscriptions whose claims are being fetched", () => {
    const state = root([sub("alice"), sub("bob")], {}, { fetchingChannelClaims: { "lbry://@bob#bob1": true } });
    expect(selectSubscriptionsBeingFetched(state)).toEqual({ "lbry://@bob#bob1": true });
    expect(selectSubscriptionsBeingFetched(root([sub("alice")]))).toEqual({});
  });
});
