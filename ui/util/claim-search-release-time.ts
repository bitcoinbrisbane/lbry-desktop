import moment from "moment";
import * as CS from "constants/claim_search";

type Params = {
  order: string | Array<string>;
  sort?: string | Array<string>;
  freshness?: string;
  channelCount?: number;
  tagCount?: number;
};

/**
 * The `release_time` filter for a claim_search that wasn't given an explicit one,
 * or undefined when results shouldn't be limited by time.
 */
export function getDefaultReleaseTime(params: Params): string | undefined {
  const { order, sort, freshness, channelCount = 0, tagCount = 0 } = params;

  if (order === CS.ORDER_BY_TOP && freshness !== CS.FRESH_ALL) {
    return `>${Math.floor(
      moment()
        .subtract(1, freshness as moment.unitOfTime.DurationConstructor)
        .startOf("hour")
        .unix()
    )}`;
  }

  if (order === CS.ORDER_BY_NEW || order === CS.ORDER_BY_TRENDING) {
    // Limiting "Oldest first" to recent releases would hide the very claims it is meant to show (#588).
    const isOldestFirst = order === CS.ORDER_BY_NEW && sort === CS.SORT_BY.OLDEST.key;

    // Warning - hack below
    // If users are following more than 10 channels or tags, limit results to stuff less than a year old
    // For more than 20, drop it down to 3 months
    // This helps with timeout issues for users that are following a ton of stuff
    // https://github.com/lbryio/lbry-sdk/issues/2420
    if (!isOldestFirst && (channelCount > 20 || tagCount > 20)) {
      return `>${Math.floor(moment().subtract(3, CS.FRESH_MONTH).startOf("week").unix())}`;
    }

    if (!isOldestFirst && (channelCount > 10 || tagCount > 10)) {
      return `>${Math.floor(moment().subtract(1, CS.FRESH_YEAR).startOf("week").unix())}`;
    }

    // Hack for at least the New page until https://github.com/lbryio/lbry-sdk/issues/2591 is fixed
    return `<${Math.floor(moment().startOf("minute").unix())}`;
  }

  return undefined;
}
