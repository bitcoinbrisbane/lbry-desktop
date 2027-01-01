import * as S from "redux/selectors/user";

const root = (user: any): any => ({ user });

describe("user selectors", () => {
  it("answer with nothing rather than throw before there is a user", () => {
    const state: any = {};
    expect(S.selectUser(state)).toBeUndefined();
    expect(S.selectUserEmail(state)).toBeNull();
    expect(S.selectUserCountryCode(state)).toBeNull();
    expect(S.selectYoutubeChannels(state)).toBeNull();
    expect(S.selectUserIsRewardApproved(state)).toBeFalsy();
    expect(S.selectUserVerifiedEmail(state)).toBeFalsy();
    expect(S.makeSelectUserPropForProp("id")(state)).toBeNull();
  });

  it("uses the primary email, else the latest claimed one", () => {
    expect(S.selectUserEmail(root({ user: { primary_email: "a@x.test", latest_claimed_email: "b@x.test" } }))).toBe(
      "a@x.test"
    );
    expect(S.selectUserEmail(root({ user: { primary_email: null, latest_claimed_email: "b@x.test" } }))).toBe(
      "b@x.test"
    );
  });

  it("verifies the email being entered, else the user's own", () => {
    const user = { primary_email: "a@x.test" };
    expect(S.selectEmailToVerify(root({ user, emailToVerify: "new@x.test" }))).toBe("new@x.test");
    expect(S.selectEmailToVerify(root({ user }))).toBe("a@x.test");
  });

  it("is a verification candidate until both the email and the identity are verified", () => {
    const candidate = (user: any) => S.selectUserIsVerificationCandidate(root({ user }));
    expect(candidate({ has_verified_email: false, is_identity_verified: false })).toBe(true);
    expect(candidate({ has_verified_email: true, is_identity_verified: false })).toBe(true);
    expect(candidate({ has_verified_email: true, is_identity_verified: true })).toBe(false);
  });

  it.each([
    ["selectEmailNewErrorMessage", "emailNewErrorMessage"],
    ["selectPasswordResetError", "passwordResetError"],
    ["selectPasswordSetError", "passwordSetError"],
  ])("%s gives the message whether the error is text or an object", (selector, key) => {
    expect((S as any)[selector](root({ [key]: "Plain" }))).toBe("Plain");
    expect((S as any)[selector](root({ [key]: { message: "From object" } }))).toBe("From object");
    expect((S as any)[selector](root({ [key]: null }))).toBeNull();
  });

  it("says the invite status failed only when the remaining count is null", () => {
    expect(S.selectUserInviteStatusFailed(root({ invitesRemaining: null }))).toBe(true);
    expect(S.selectUserInviteStatusFailed(root({ invitesRemaining: 0 }))).toBe(false);
    expect(S.selectUserInviteStatusFailed(root({ invitesRemaining: 3 }))).toBe(false);
    expect(S.selectUserInviteStatusFailed(root({}))).toBe(false);
  });

  it("gives the first referral code, or empty text when there is none", () => {
    expect(S.selectUserInviteReferralCode(root({ referralCode: ["abc", "def"] }))).toBe("abc");
    expect(S.selectUserInviteReferralCode(root({}))).toBe("");
  });

  it("reports YouTube import progress only once a total is known", () => {
    expect(S.selectYouTubeImportVideosComplete(root({}))).toBeUndefined();
    expect(S.selectYouTubeImportVideosComplete(root({ youtubeChannelImportTotal: 10 }))).toEqual([0, 10]);
    expect(
      S.selectYouTubeImportVideosComplete(root({ youtubeChannelImportTotal: 10, youtubeChannelImportComplete: 4 }))
    ).toEqual([4, 10]);
  });

  it("reads one property of the user", () => {
    expect(S.makeSelectUserPropForProp("id")(root({ user: { id: 7 } }))).toBe(7);
  });
});
