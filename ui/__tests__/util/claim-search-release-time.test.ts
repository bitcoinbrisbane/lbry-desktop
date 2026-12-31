import moment from "moment";
import * as CS from "constants/claim_search";
import { getDefaultReleaseTime } from "util/claim-search-release-time";

const NEW = CS.ORDER_BY_NEW;
const OLDEST = CS.SORT_BY.OLDEST.key;
const NEWEST = CS.SORT_BY.NEWEST.key;

// "after 3 months ago" -> 3, "before now" -> null
function monthsBack(releaseTime?: string) {
  if (!releaseTime || releaseTime[0] !== ">") return null;
  return Math.round(moment().diff(moment.unix(Number(releaseTime.slice(1))), "months", true));
}

describe("getDefaultReleaseTime", () => {
  it("does not hide old claims when sorting by oldest first (#588)", () => {
    for (const count of [5, 15, 50]) {
      expect(getDefaultReleaseTime({ order: NEW, sort: OLDEST, channelCount: count })).toMatch(/^<\d+$/);
      expect(getDefaultReleaseTime({ order: NEW, sort: OLDEST, tagCount: count })).toMatch(/^<\d+$/);
    }
  });

  it("still limits newest first when following many channels or tags", () => {
    expect(getDefaultReleaseTime({ order: NEW, sort: NEWEST, channelCount: 10 })).toMatch(/^<\d+$/);
    expect(monthsBack(getDefaultReleaseTime({ order: NEW, sort: NEWEST, channelCount: 11 }))).toBe(12);
    expect(monthsBack(getDefaultReleaseTime({ order: NEW, sort: NEWEST, tagCount: 21 }))).toBe(3);
  });

  it("ignores a leftover sort when ordering by trending", () => {
    expect(monthsBack(getDefaultReleaseTime({ order: CS.ORDER_BY_TRENDING, sort: OLDEST, channelCount: 21 }))).toBe(3);
  });

  it("uses the freshness for top, and no limit for all time", () => {
    expect(monthsBack(getDefaultReleaseTime({ order: CS.ORDER_BY_TOP, freshness: CS.FRESH_YEAR }))).toBe(12);
    expect(getDefaultReleaseTime({ order: CS.ORDER_BY_TOP, freshness: CS.FRESH_ALL })).toBeUndefined();
  });
});
