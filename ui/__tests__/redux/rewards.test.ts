import * as ACTIONS from "constants/action_types";
import reducer from "redux/reducers/rewards";

const init = (): any => reducer(undefined, { type: "@@INIT" });
const act = (state: any, type: string, data: any = {}): any => reducer(state, { type, data });

const reward = (id: number, type: string, extra: any = {}) => ({
  id,
  reward_type: type,
  claim_code: `code-${id}`,
  ...extra,
});
const fetched = (...rewards: any[]) => act(init(), ACTIONS.FETCH_REWARDS_COMPLETED, { userRewards: rewards });

describe("rewards reducer", () => {
  it("returns the same state for an action it does not know", () => {
    const state = init();
    expect(reducer(state, { type: "SOMETHING_ELSE" })).toBe(state);
  });

  it("splits fetched rewards into claimed (with a transaction) and unclaimed", () => {
    const state = act(act(init(), ACTIONS.FETCH_REWARDS_STARTED), ACTIONS.FETCH_REWARDS_COMPLETED, {
      userRewards: [reward(1, "new_user", { transaction_id: "tx1" }), reward(2, "first_publish")],
    });
    expect(state.fetching).toBe(false);
    expect(Object.keys(state.claimedRewardsById)).toEqual(["1"]);
    expect(state.unclaimedRewards.map((r: any) => r.id)).toEqual([2]);
  });

  it("replaces the earlier lists on a new fetch", () => {
    const state = act(
      fetched(reward(1, "a", { transaction_id: "tx" }), reward(2, "b")),
      ACTIONS.FETCH_REWARDS_COMPLETED,
      {
        userRewards: [reward(3, "c")],
      }
    );
    expect(state.claimedRewardsById).toEqual({});
    expect(state.unclaimedRewards.map((r: any) => r.id)).toEqual([3]);
  });

  describe("claiming", () => {
    it("marks the reward's type as pending, and clears an earlier error", () => {
      const failed = act(fetched(reward(2, "first_publish")), ACTIONS.CLAIM_REWARD_FAILURE, {
        reward: reward(2, "first_publish"),
        error: { message: "No" },
      });
      const started = act(failed, ACTIONS.CLAIM_REWARD_STARTED, { reward: reward(2, "first_publish") });
      expect(started.claimPendingByType).toEqual({ first_publish: true });
      expect(started.claimErrorsByType).toEqual({});
    });

    it("moves a claimed reward from unclaimed to claimed, and is no longer pending", () => {
      const start = act(
        fetched(reward(2, "first_publish"), reward(3, "many_downloads")),
        ACTIONS.CLAIM_REWARD_STARTED,
        {
          reward: reward(2, "first_publish"),
        }
      );
      const done = act(start, ACTIONS.CLAIM_REWARD_SUCCESS, {
        reward: reward(2, "first_publish", { transaction_id: "tx" }),
      });
      expect(done.unclaimedRewards.map((r: any) => r.id)).toEqual([3]);
      expect(done.claimedRewardsById[2].transaction_id).toBe("tx");
      expect(done.claimPendingByType).toEqual({});
    });

    it("does not change the previous state when a claim succeeds", () => {
      const start = fetched(reward(2, "first_publish"), reward(3, "many_downloads"));
      const before = JSON.parse(JSON.stringify(start));
      act(start, ACTIONS.CLAIM_REWARD_SUCCESS, { reward: reward(2, "first_publish") });
      expect(start).toEqual(before);
    });

    it("leaves the unclaimed list alone when the claimed reward was not in it", () => {
      const start = fetched(reward(2, "first_publish"), reward(3, "many_downloads"));
      const done = act(start, ACTIONS.CLAIM_REWARD_SUCCESS, { reward: reward(9, "referral") });
      expect(done.unclaimedRewards.map((r: any) => r.id)).toEqual([2, 3]);
      expect(done.claimedRewardsById[9]).toBeTruthy();
    });

    it("records a failure's message, and stops being pending", () => {
      const start = act(fetched(reward(2, "first_publish")), ACTIONS.CLAIM_REWARD_STARTED, {
        reward: reward(2, "first_publish"),
      });
      const failed = act(start, ACTIONS.CLAIM_REWARD_FAILURE, {
        reward: reward(2, "first_publish"),
        error: { message: "Not eligible" },
      });
      expect(failed.claimErrorsByType).toEqual({ first_publish: "Not eligible" });
      expect(failed.claimPendingByType).toEqual({});
      expect(failed.unclaimedRewards).toHaveLength(1);
    });

    it("clears an error without touching a claim that is under way", () => {
      let state = act(fetched(reward(2, "a"), reward(3, "b")), ACTIONS.CLAIM_REWARD_FAILURE, {
        reward: reward(2, "a"),
        error: { message: "No" },
      });
      state = act(state, ACTIONS.CLAIM_REWARD_STARTED, { reward: reward(3, "b") });
      state = act(state, ACTIONS.CLAIM_REWARD_CLEAR_ERROR, { reward: reward(2, "a") });
      expect(state.claimErrorsByType).toEqual({});
      expect(state.claimPendingByType).toEqual({ b: true });
    });

    it("changes nothing when there is no reward to mark", () => {
      const state = act(init(), ACTIONS.CLAIM_REWARD_STARTED, { reward: null });
      expect(state.claimPendingByType).toEqual({});
      expect(state.claimErrorsByType).toEqual({});
    });
  });

  it("holds the ids of rewarded content", () => {
    expect(act(init(), ACTIONS.FETCH_REWARD_CONTENT_COMPLETED, { claimIds: ["c1"] }).rewardedContentClaimIds).toEqual([
      "c1",
    ]);
  });
});
