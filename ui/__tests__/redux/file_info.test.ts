import * as ACTIONS from "constants/action_types";
import { fileInfoReducer as reducer } from "redux/reducers/file_info";

const init = (): any => reducer(undefined, { type: "@@INIT" });
const act = (state: any, type: string, data: any = {}): any => reducer(state, { type, data });
const file = (outpoint: string, extra: any = {}) => ({ outpoint, claim_name: "video", ...extra });

describe("file_info reducer", () => {
  it("returns the same state for an action it does not know", () => {
    const state = init();
    expect(reducer(state, { type: "SOMETHING_ELSE" })).toBe(state);
  });

  describe("the file list", () => {
    it("is fetching from start until the list arrives, keyed by outpoint", () => {
      const started = act(init(), ACTIONS.FILE_LIST_STARTED);
      expect(started.isFetchingFileList).toBe(true);
      const done = act(started, ACTIONS.FILE_LIST_SUCCEEDED, { fileInfos: [file("tx:0"), file("tx:1")] });
      expect(done.isFetchingFileList).toBe(false);
      expect(Object.keys(done.byOutpoint)).toEqual(["tx:0", "tx:1"]);
    });

    it("adds to the files already known, and skips one without an outpoint", () => {
      const first = act(init(), ACTIONS.FILE_LIST_SUCCEEDED, { fileInfos: [file("tx:0")] });
      const second = act(first, ACTIONS.FILE_LIST_SUCCEEDED, {
        fileInfos: [file("tx:1"), { claim_name: "no outpoint" }],
      });
      expect(Object.keys(second.byOutpoint)).toEqual(["tx:0", "tx:1"]);
      expect(Object.keys(first.byOutpoint)).toEqual(["tx:0"]);
    });

    it("takes an empty list", () => {
      expect(act(init(), ACTIONS.FILE_LIST_SUCCEEDED, { fileInfos: [] }).byOutpoint).toEqual({});
    });
  });

  describe("one file's info", () => {
    it("is fetching until it completes, then holds the info", () => {
      const started = act(init(), ACTIONS.FETCH_FILE_INFO_STARTED, { outpoint: "tx:0" });
      expect(started.fetching).toEqual({ "tx:0": true });
      const done = act(started, ACTIONS.FETCH_FILE_INFO_COMPLETED, { outpoint: "tx:0", fileInfo: file("tx:0") });
      expect(done.fetching).toEqual({});
      expect(done.byOutpoint["tx:0"]).toEqual(file("tx:0"));
    });

    it("stops fetching on failure without touching the files held, or another fetch", () => {
      let state = act(init(), ACTIONS.FILE_LIST_SUCCEEDED, { fileInfos: [file("tx:0")] });
      state = act(state, ACTIONS.FETCH_FILE_INFO_STARTED, { outpoint: "tx:0" });
      state = act(state, ACTIONS.FETCH_FILE_INFO_STARTED, { outpoint: "tx:1" });
      state = act(state, ACTIONS.FETCH_FILE_INFO_FAILED, { outpoint: "tx:0" });
      expect(state.fetching).toEqual({ "tx:1": true });
      expect(state.byOutpoint["tx:0"]).toEqual(file("tx:0"));
    });
  });

  describe("downloading", () => {
    const started = () =>
      act(init(), ACTIONS.DOWNLOADING_STARTED, { outpoint: "tx:0", fileInfo: file("tx:0", { written_bytes: 0 }) });

    it("marks the file as downloading and holds its info", () => {
      expect(started().downloadingByOutpoint).toEqual({ "tx:0": true });
      expect(started().byOutpoint["tx:0"].written_bytes).toBe(0);
    });

    it("updates the info as it progresses", () => {
      const state = act(started(), ACTIONS.DOWNLOADING_PROGRESSED, {
        outpoint: "tx:0",
        fileInfo: file("tx:0", { written_bytes: 500 }),
      });
      expect(state.byOutpoint["tx:0"].written_bytes).toBe(500);
      expect(state.downloadingByOutpoint).toEqual({ "tx:0": true });
    });

    it("is no longer downloading once complete, and keeps the final info", () => {
      const state = act(started(), ACTIONS.DOWNLOADING_COMPLETED, {
        outpoint: "tx:0",
        fileInfo: file("tx:0", { completed: true }),
      });
      expect(state.downloadingByOutpoint).toEqual({});
      expect(state.byOutpoint["tx:0"].completed).toBe(true);
    });

    it("is no longer downloading when cancelled, and keeps what it had", () => {
      const state = act(started(), ACTIONS.DOWNLOADING_CANCELED, { outpoint: "tx:0" });
      expect(state.downloadingByOutpoint).toEqual({});
      expect(state.byOutpoint["tx:0"]).toBeTruthy();
    });

    it("does not change the previous state", () => {
      const state = started();
      const before = JSON.parse(JSON.stringify(state));
      act(state, ACTIONS.DOWNLOADING_COMPLETED, { outpoint: "tx:0", fileInfo: file("tx:0", { completed: true }) });
      act(state, ACTIONS.FILE_DELETE, { outpoint: "tx:0" });
      expect(state).toEqual(before);
    });
  });

  it("forgets a deleted file, including a download of it, and leaves the others", () => {
    let state = act(init(), ACTIONS.FILE_LIST_SUCCEEDED, { fileInfos: [file("tx:0"), file("tx:1")] });
    state = act(state, ACTIONS.DOWNLOADING_STARTED, { outpoint: "tx:0", fileInfo: file("tx:0") });
    state = act(state, ACTIONS.FILE_DELETE, { outpoint: "tx:0" });
    expect(Object.keys(state.byOutpoint)).toEqual(["tx:1"]);
    expect(state.downloadingByOutpoint).toEqual({});
  });

  it("deleting a file that is not known changes nothing held", () => {
    const state = act(init(), ACTIONS.FILE_LIST_SUCCEEDED, { fileInfos: [file("tx:0")] });
    expect(act(state, ACTIONS.FILE_DELETE, { outpoint: "nope:9" }).byOutpoint).toEqual(state.byOutpoint);
  });
});
