import {
  makeSelectChannelIsMuted,
  selectMutedAndBlockedChannelIds,
  selectMutedChannels,
} from "redux/selectors/blocked";

const A = "lbry://@alice#aaa111";
const B = "lbry://@bob#bbb222";
const C = "lbry://@carol:ccc333";
const root = (blockedChannels: any[], moderationBlockList?: any): any => ({
  blocked: { blockedChannels },
  comments: { moderationBlockList },
});

describe("blocked selectors", () => {
  it("lists muted channels, leaving out anything that is not a uri", () => {
    expect(selectMutedChannels(root([A, null, 5, B]))).toEqual([A, B]);
  });

  it("says whether one channel is muted", () => {
    expect(makeSelectChannelIsMuted(A)(root([A]))).toBe(true);
    expect(makeSelectChannelIsMuted(B)(root([A]))).toBe(false);
    expect(makeSelectChannelIsMuted(A)(root([]))).toBe(false);
  });

  it("joins muted and blocked channels into one sorted list of claim ids, each once", () => {
    expect(selectMutedAndBlockedChannelIds(root([B, A], [A, C]))).toEqual(["aaa111", "bbb222", "ccc333"]);
  });

  it("works before the block list has been fetched", () => {
    expect(selectMutedAndBlockedChannelIds(root([A], undefined))).toEqual(["aaa111"]);
    expect(selectMutedAndBlockedChannelIds(root([], null))).toEqual([]);
  });
});
