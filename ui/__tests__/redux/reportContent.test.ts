import * as ACTIONS from "constants/action_types";
import reducer from "redux/reducers/reportContent";
import { selectIsReportingContent, selectReportContentError } from "redux/selectors/reportContent";

const init = () => reducer(undefined, { type: "@@INIT" });
const act = (state: any, type: string, data?: any) => reducer(state, { type, data });
const root = (reportContent: any) => ({ reportContent });

describe("reportContent reducer and selectors", () => {
  it("starts idle with no error", () => {
    expect(selectIsReportingContent(root(init()))).toBe(false);
    expect(selectReportContentError(root(init()))).toBe("");
  });

  it("is reporting from start until it completes", () => {
    const started = act(init(), ACTIONS.REPORT_CONTENT_STARTED);
    expect(selectIsReportingContent(root(started))).toBe(true);
    expect(selectIsReportingContent(root(act(started, ACTIONS.REPORT_CONTENT_COMPLETED)))).toBe(false);
  });

  it("keeps a failure's message until the next attempt starts", () => {
    const failed = act(act(init(), ACTIONS.REPORT_CONTENT_STARTED), ACTIONS.REPORT_CONTENT_FAILED, "Server said no");
    expect(selectIsReportingContent(root(failed))).toBe(false);
    expect(selectReportContentError(root(failed))).toBe("Server said no");
    expect(selectReportContentError(root(act(failed, ACTIONS.REPORT_CONTENT_STARTED)))).toBe("");
  });
});
