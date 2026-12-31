import * as ACTIONS from "constants/action_types";
import { CHANNEL_ANONYMOUS } from "constants/claim";
import { publishReducer as reducer } from "redux/reducers/publish";

const init = (): any => reducer(undefined, { type: "@@INIT" });
const act = (state: any, type: string, data: any = {}): any => reducer(state, { type, data });

describe("publish reducer", () => {
  it("starts as an anonymous, free publish with the smallest bid", () => {
    expect(init()).toMatchObject({ channel: CHANNEL_ANONYMOUS, contentIsFree: true, bid: 0.01, name: "", tags: [] });
  });

  it("merges a form update into what is already filled in", () => {
    let state = act(init(), ACTIONS.UPDATE_PUBLISH_FORM, { title: "My video", name: "my-video" });
    state = act(state, ACTIONS.UPDATE_PUBLISH_FORM, { title: "Better title" });
    expect(state).toMatchObject({ title: "Better title", name: "my-video" });
  });

  it("does not change the previous state on a form update", () => {
    const state = init();
    const before = JSON.parse(JSON.stringify(state));
    act(state, ACTIONS.UPDATE_PUBLISH_FORM, { title: "x", tags: ["a"] });
    expect(JSON.parse(JSON.stringify(state))).toEqual(before);
  });

  describe("CLEAR_PUBLISH", () => {
    const filled = () =>
      act(init(), ACTIONS.UPDATE_PUBLISH_FORM, {
        title: "My video",
        name: "my-video",
        filePath: "/tmp/a.mp4",
        editingURI: "lbry://my-video#abc",
        channel: "@alice",
        bid: 2,
        optimize: true,
        language: "de",
        publishSuccess: true,
      });

    it("empties the form", () => {
      const state = act(filled(), ACTIONS.CLEAR_PUBLISH);
      expect(state).toMatchObject({ title: "", name: "", filePath: undefined, editingURI: undefined });
      expect(state.publishSuccess).toBe(false);
    });

    it("keeps the channel, bid, optimise choice and language for the next publish", () => {
      expect(act(filled(), ACTIONS.CLEAR_PUBLISH)).toMatchObject({
        channel: "@alice",
        bid: 2,
        optimize: true,
        language: "de",
      });
    });

    it("falls back to the smallest bid when the bid was emptied", () => {
      const state = act(act(filled(), ACTIONS.UPDATE_PUBLISH_FORM, { bid: 0 }), ACTIONS.CLEAR_PUBLISH);
      expect(state.bid).toBe(0.01);
    });
  });

  it("tracks a publish from start to success or failure", () => {
    const started = act(act(init(), ACTIONS.UPDATE_PUBLISH_FORM, { publishSuccess: true }), ACTIONS.PUBLISH_START);
    expect(started).toMatchObject({ publishing: true, publishSuccess: false });
    expect(act(started, ACTIONS.PUBLISH_SUCCESS)).toMatchObject({ publishing: false, publishSuccess: true });
    expect(act(started, ACTIONS.PUBLISH_FAIL)).toMatchObject({ publishing: false, publishSuccess: false });
  });

  it("keeps the form when a publish fails, so it can be tried again", () => {
    const filled = act(init(), ACTIONS.UPDATE_PUBLISH_FORM, { title: "My video", name: "my-video" });
    expect(act(act(filled, ACTIONS.PUBLISH_START), ACTIONS.PUBLISH_FAIL)).toMatchObject({
      title: "My video",
      name: "my-video",
    });
  });

  describe("DO_PREPARE_EDIT", () => {
    const edit = (data: any, from = init()) => act(from, ACTIONS.DO_PREPARE_EDIT, data);

    it("fills the form from the claim, with the full uri to edit and the short one to show", () => {
      const state = edit({ name: "my-video", channel: "@alice", title: "Old", uri: "lbry://@alice#a1/my-video#b2" });
      expect(state).toMatchObject({
        name: "my-video",
        channel: "@alice",
        title: "Old",
        editingURI: "lbry://@alice#a1/my-video#b2",
        uri: "lbry://@alice/my-video",
      });
    });

    it("builds the short uri without a channel for an anonymous claim", () => {
      expect(edit({ name: "my-video", uri: "lbry://my-video#b2" }).uri).toBe("lbry://my-video");
    });

    it("starts from an empty form, not from what was typed before", () => {
      const typed = act(init(), ACTIONS.UPDATE_PUBLISH_FORM, { description: "left over", tags: ["old"] });
      const state = edit({ name: "my-video", uri: "lbry://my-video#b2" }, typed);
      expect(state.description).toBe("");
      expect(state.tags).toEqual([]);
    });
  });
});
