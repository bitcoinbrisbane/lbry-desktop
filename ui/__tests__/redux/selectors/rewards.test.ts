// The rewards module pulls in the daemon client and the API client; the selectors only need its type names.
jest.mock("rewards", () => ({
  __esModule: true,
  default: {
    TYPE_NEW_USER: "new_user",
    TYPE_CONFIRM_EMAIL: "email_provided",
    TYPE_REFERRAL: "referrer",
    TYPE_REFEREE: "referee",
  },
}));

import * as S from "redux/selectors/rewards";

const reward = (type: string, amount: number, extra: any = {}) => ({
  reward_type: type,
  reward_amount: amount,
  claim_code: `code-${type}`,
  ...extra,
});
const root = (rewards: any = {}): any => ({
  rewards: {
    unclaimedRewards: [],
    claimedRewardsById: {},
    claimPendingByType: {},
    claimErrorsByType: {},
    ...rewards,
  },
});

describe("rewards selectors", () => {
  it("adds up the unclaimed rewards, and gives 0 for none", () => {
    expect(S.selectUnclaimedRewardValue(root())).toBe(0);
    expect(S.selectUnclaimedRewardValue(root({ unclaimedRewards: [reward("a", 2), reward("b", 3.5)] }))).toBe(5.5);
  });

  it("lists claimed rewards, and indexes them by transaction", () => {
    const one = reward("a", 1, { transaction_id: "tx1" });
    const two = reward("b", 2, { transaction_id: "tx2" });
    const state = root({ claimedRewardsById: { 1: one, 2: two } });
    expect(S.selectClaimedRewards(state)).toEqual([one, two]);
    expect(S.selectClaimedRewardsByTransactionId(state)).toEqual({ tx1: one, tx2: two });
    expect(S.selectClaimedRewardsByTransactionId(root())).toEqual({});
  });

  it("finds an unclaimed reward by type or by claim code, and its amount", () => {
    const state = root({ unclaimedRewards: [reward("first_publish", 4), reward("new_channel", 2)] });
    expect(S.makeSelectRewardByType()(state, "new_channel")).toMatchObject({ reward_amount: 2 });
    expect(S.makeSelectRewardByClaimCode()(state, "code-first_publish")).toMatchObject({ reward_amount: 4 });
    expect(S.makeSelectRewardAmountByType()(state, "first_publish")).toBe(4);
    expect(S.makeSelectRewardByType()(state, "nope")).toBeUndefined();
    expect(S.makeSelectRewardAmountByType()(state, "nope")).toBe(0);
  });

  it("reads the pending flag and the error for the reward type in the props", () => {
    const state = root({ claimPendingByType: { new_user: true }, claimErrorsByType: { new_user: "Not eligible" } });
    expect(S.makeSelectIsRewardClaimPending()(state, { reward_type: "new_user" })).toBe(true);
    expect(S.makeSelectIsRewardClaimPending()(state, { reward_type: "other" })).toBeUndefined();
    expect(S.makeSelectClaimRewardError()(state, { reward_type: "new_user" })).toBe("Not eligible");
  });

  it("says fetching as a plain true or false", () => {
    expect(S.selectFetchingRewards(root())).toBe(false);
    expect(S.selectFetchingRewards(root({ fetching: true }))).toBe(true);
  });

  it("finds the referral reward, and whether a referee reward is waiting", () => {
    const state = root({ unclaimedRewards: [reward("referrer", 5), reward("referee", 1)] });
    expect(S.selectReferralReward(state)).toMatchObject({ reward_amount: 5 });
    expect(S.selectHasUnclaimedRefereeReward(state)).toBe(true);
    expect(S.selectReferralReward(root())).toBeUndefined();
    expect(S.selectHasUnclaimedRefereeReward(root())).toBe(false);
  });

  it("is claiming the initial rewards while either of the two is pending", () => {
    expect(S.selectIsClaimingInitialRewards(root())).toBe(false);
    expect(S.selectIsClaimingInitialRewards(root({ claimPendingByType: { new_user: true } }))).toBe(true);
    expect(S.selectIsClaimingInitialRewards(root({ claimPendingByType: { email_provided: true } }))).toBe(true);
    expect(S.selectIsClaimingInitialRewards(root({ claimPendingByType: { first_publish: true } }))).toBe(false);
  });

  it("has claimed the initial rewards only when both are claimed, skipping empty entries", () => {
    const claimed = (...types: string[]) =>
      S.selectHasClaimedInitialRewards(
        root({ claimedRewardsById: Object.fromEntries([[0, null], ...types.map((t, i) => [i + 1, reward(t, 1)])]) })
      );
    expect(claimed()).toBe(false);
    expect(claimed("new_user")).toBe(false);
    expect(claimed("new_user", "email_provided")).toBe(true);
  });
});
