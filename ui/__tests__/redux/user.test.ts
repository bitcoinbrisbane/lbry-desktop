import * as ACTIONS from "constants/action_types";
import reducer from "redux/reducers/user";

const init = (): any => reducer(undefined, { type: "@@INIT" });
const act = (state: any, type: string, data: any = {}): any => reducer(state, { type, data });
const USER = { id: 7, primary_email: "a@example.com", has_verified_email: true };
const signedIn = () => act(init(), ACTIONS.AUTHENTICATION_SUCCESS, { accessToken: "tok", user: USER });

describe("user reducer", () => {
  it("returns the same state for an action it does not know", () => {
    const state = init();
    expect(reducer(state, { type: "SOMETHING_ELSE" })).toBe(state);
  });

  describe("signing in", () => {
    it("is pending and without a token while authenticating", () => {
      const state = act(signedIn(), ACTIONS.AUTHENTICATION_STARTED);
      expect(state).toMatchObject({ authenticationIsPending: true, userIsPending: true });
      expect(state.accessToken).toBeUndefined();
    });

    it("holds the user and token on success", () => {
      expect(signedIn()).toMatchObject({
        authenticationIsPending: false,
        userIsPending: false,
        accessToken: "tok",
        user: USER,
      });
    });

    it("has no user after a failure", () => {
      const state = act(act(init(), ACTIONS.AUTHENTICATION_STARTED), ACTIONS.AUTHENTICATION_FAILURE);
      expect(state).toMatchObject({ authenticationIsPending: false, userIsPending: false, user: null });
    });

    it("takes a fresh access token", () => {
      expect(act(signedIn(), ACTIONS.FETCH_ACCESS_TOKEN_SUCCESS, { token: "new" }).accessToken).toBe("new");
    });
  });

  describe("fetching the user", () => {
    it("is pending until it arrives", () => {
      const started = act(init(), ACTIONS.USER_FETCH_STARTED);
      expect(started.userIsPending).toBe(true);
      expect(act(started, ACTIONS.USER_FETCH_SUCCESS, { user: USER })).toMatchObject({
        userIsPending: false,
        user: USER,
      });
    });

    it("stops asking for verification once the email is verified, and keeps asking until then", () => {
      const waiting = act(init(), ACTIONS.USER_EMAIL_VERIFY_SET, { email: "a@example.com" });
      expect(act(waiting, ACTIONS.USER_FETCH_SUCCESS, { user: USER }).emailToVerify).toBeNull();
      const unverified = { ...USER, has_verified_email: false };
      expect(act(waiting, ACTIONS.USER_FETCH_SUCCESS, { user: unverified }).emailToVerify).toBe("a@example.com");
    });

    it("has no user after a failure", () => {
      expect(act(signedIn(), ACTIONS.USER_FETCH_FAILURE).user).toBeNull();
    });
  });

  describe("adding an email", () => {
    it("clears earlier errors when a new attempt starts", () => {
      let state = act(init(), ACTIONS.USER_EMAIL_NEW_FAILURE, { error: "Bad email" });
      state = act(act(state, ACTIONS.USER_EMAIL_NEW_EXISTS), ACTIONS.USER_EMAIL_NEW_DOES_NOT_EXIST);
      expect(state).toMatchObject({
        emailNewErrorMessage: "Bad email",
        emailAlreadyExists: true,
        emailDoesNotExist: true,
      });
      expect(act(state, ACTIONS.USER_EMAIL_NEW_STARTED)).toMatchObject({
        emailNewIsPending: true,
        emailNewErrorMessage: "",
        emailAlreadyExists: false,
        emailDoesNotExist: false,
      });
    });

    it("puts the new email on the user and waits for it to be verified", () => {
      const start = signedIn();
      const state = act(start, ACTIONS.USER_EMAIL_NEW_SUCCESS, { email: "b@example.com" });
      expect(state).toMatchObject({ emailToVerify: "b@example.com", emailNewIsPending: false });
      expect(state.user.primary_email).toBe("b@example.com");
      expect(start.user.primary_email).toBe("a@example.com");
    });

    it("works before there is a user", () => {
      expect(act(init(), ACTIONS.USER_EMAIL_NEW_SUCCESS, { email: "b@example.com" }).user).toEqual({
        primary_email: "b@example.com",
      });
    });

    it("clears the entry, taking the email off the user without changing the previous state", () => {
      const start = act(signedIn(), ACTIONS.USER_EMAIL_NEW_SUCCESS, { email: "b@example.com" });
      const state = act(start, ACTIONS.USER_EMAIL_NEW_CLEAR_ENTRY);
      expect(state).toMatchObject({ emailToVerify: null, emailAlreadyExists: false, passwordExistsForUser: false });
      expect("primary_email" in state.user).toBe(false);
      expect(state.user.id).toBe(7);
      expect(start.user.primary_email).toBe("b@example.com");
    });
  });

  describe("verifying an email", () => {
    it("is pending, then puts the verified email on the user", () => {
      const started = act(signedIn(), ACTIONS.USER_EMAIL_VERIFY_STARTED);
      expect(started).toMatchObject({ emailVerifyIsPending: true, emailVerifyErrorMessage: "" });
      const done = act(started, ACTIONS.USER_EMAIL_VERIFY_SUCCESS, { email: "b@example.com" });
      expect(done).toMatchObject({ emailVerifyIsPending: false, emailToVerify: "" });
      expect(done.user.primary_email).toBe("b@example.com");
    });

    it("records a failure's message, which the next attempt clears", () => {
      const failed = act(init(), ACTIONS.USER_EMAIL_VERIFY_FAILURE, { error: "Wrong code" });
      expect(failed).toMatchObject({ emailVerifyIsPending: false, emailVerifyErrorMessage: "Wrong code" });
      expect(act(failed, ACTIONS.USER_EMAIL_VERIFY_STARTED).emailVerifyErrorMessage).toBe("");
    });

    it("tracks the verification email being sent again", () => {
      const sending = act(init(), ACTIONS.USER_EMAIL_VERIFY_RETRY_STARTED);
      expect(sending.resendingVerificationEmail).toBe(true);
      expect(act(sending, ACTIONS.USER_EMAIL_VERIFY_RETRY_SUCCESS).resendingVerificationEmail).toBe(false);
      expect(act(sending, ACTIONS.USER_EMAIL_VERIFY_RETRY_FAILURE).resendingVerificationEmail).toBe(false);
    });
  });

  describe("phone", () => {
    it("puts the country code on the user without changing the previous state", () => {
      const start = signedIn();
      const state = act(start, ACTIONS.USER_PHONE_NEW_STARTED, { country_code: "61" });
      expect(state).toMatchObject({ phoneNewIsPending: true, phoneNewErrorMessage: "" });
      expect(state.user.country_code).toBe("61");
      expect("country_code" in start.user).toBe(false);
    });

    it("waits for the phone to be verified, then holds the verified user", () => {
      let state = act(init(), ACTIONS.USER_PHONE_NEW_SUCCESS, { phone: "0400" });
      expect(state).toMatchObject({ phoneToVerify: "0400", phoneNewIsPending: false });
      state = act(state, ACTIONS.USER_PHONE_VERIFY_STARTED);
      expect(state.phoneVerifyIsPending).toBe(true);
      state = act(state, ACTIONS.USER_PHONE_VERIFY_SUCCESS, { user: USER });
      expect(state).toMatchObject({ phoneToVerify: "", phoneVerifyIsPending: false, user: USER });
    });

    it("records failures, and forgets the phone on reset", () => {
      expect(act(init(), ACTIONS.USER_PHONE_NEW_FAILURE, { error: "Bad number" }).phoneNewErrorMessage).toBe(
        "Bad number"
      );
      expect(act(init(), ACTIONS.USER_PHONE_VERIFY_FAILURE, { error: "Wrong code" }).phoneVerifyErrorMessage).toBe(
        "Wrong code"
      );
      const waiting = act(init(), ACTIONS.USER_PHONE_NEW_SUCCESS, { phone: "0400" });
      expect(act(waiting, ACTIONS.USER_PHONE_RESET).phoneToVerify).toBeNull();
    });
  });

  describe("identity", () => {
    it("is pending, then holds the verified user or the error", () => {
      const started = act(init(), ACTIONS.USER_IDENTITY_VERIFY_STARTED);
      expect(started.identityVerifyIsPending).toBe(true);
      expect(act(started, ACTIONS.USER_IDENTITY_VERIFY_SUCCESS, { user: USER })).toMatchObject({
        identityVerifyIsPending: false,
        user: USER,
      });
      expect(act(started, ACTIONS.USER_IDENTITY_VERIFY_FAILURE, { error: "Declined" })).toMatchObject({
        identityVerifyIsPending: false,
        identityVerifyErrorMessage: "Declined",
      });
    });
  });

  describe("invites", () => {
    it("holds the invite status once fetched, and empties it on failure", () => {
      const started = act(init(), ACTIONS.USER_INVITE_STATUS_FETCH_STARTED);
      expect(started.inviteStatusIsPending).toBe(true);
      const done = act(started, ACTIONS.USER_INVITE_STATUS_FETCH_SUCCESS, {
        invitesRemaining: 3,
        invitees: [{ email: "x@example.com" }],
        referralLink: "https://example.com/r/abc",
        referralCode: "abc",
      });
      expect(done).toMatchObject({ inviteStatusIsPending: false, invitesRemaining: 3, referralCode: "abc" });
      expect(act(done, ACTIONS.USER_INVITE_STATUS_FETCH_FAILURE)).toMatchObject({
        inviteStatusIsPending: false,
        invitesRemaining: null,
        invitees: null,
      });
    });

    it("tracks sending an invite, with the error's message on failure", () => {
      const started = act(init(), ACTIONS.USER_INVITE_NEW_STARTED);
      expect(started.inviteNewIsPending).toBe(true);
      expect(act(started, ACTIONS.USER_INVITE_NEW_SUCCESS).inviteNewIsPending).toBe(false);
      const failed = act(started, ACTIONS.USER_INVITE_NEW_FAILURE, { error: { message: "No invites left" } });
      expect(failed).toMatchObject({ inviteNewIsPending: false, inviteNewErrorMessage: "No invites left" });
      expect(act(failed, ACTIONS.USER_INVITE_NEW_STARTED).inviteNewErrorMessage).toBe("");
    });
  });

  describe("referrer", () => {
    it("is pending, then done, with the error's message on failure, and reset clears it", () => {
      const started = act(init(), ACTIONS.USER_SET_REFERRER_STARTED);
      expect(started.referrerSetIsPending).toBe(true);
      expect(act(started, ACTIONS.USER_SET_REFERRER_SUCCESS)).toMatchObject({
        referrerSetIsPending: false,
        referrerSetError: "",
      });
      const failed = act(started, ACTIONS.USER_SET_REFERRER_FAILURE, { error: { message: "Unknown code" } });
      expect(failed).toMatchObject({ referrerSetIsPending: false, referrerSetError: "Unknown code" });
      expect(act(failed, ACTIONS.USER_SET_REFERRER_RESET).referrerSetError).toBe("");
      expect(act(failed, ACTIONS.USER_SET_REFERRER_STARTED).referrerSetError).toBe("");
    });
  });

  describe("YouTube import", () => {
    it("adds up videos published and transferred across channels", () => {
      const state = act(act(init(), ACTIONS.USER_YOUTUBE_IMPORT_STARTED), ACTIONS.USER_YOUTUBE_IMPORT_SUCCESS, [
        { total_published_videos: 10, total_transferred: 4 },
        { total_published_videos: 5, total_transferred: 5 },
      ]);
      expect(state).toMatchObject({
        youtubeChannelImportPending: false,
        youtubeChannelImportTotal: 15,
        youtubeChannelImportComplete: 9,
      });
    });

    it("counts zero for no channels, and records a failure", () => {
      expect(act(init(), ACTIONS.USER_YOUTUBE_IMPORT_SUCCESS, [])).toMatchObject({
        youtubeChannelImportTotal: 0,
        youtubeChannelImportComplete: 0,
      });
      expect(act(init(), ACTIONS.USER_YOUTUBE_IMPORT_FAILURE, "Not found").youtubeChannelImportErrorMessage).toBe(
        "Not found"
      );
    });
  });

  describe("password", () => {
    it("tracks a reset: pending, then success or the error", () => {
      const started = act(init(), ACTIONS.USER_PASSWORD_RESET_STARTED);
      expect(started).toMatchObject({
        passwordResetPending: true,
        passwordResetSuccess: false,
        passwordResetError: null,
      });
      expect(act(started, ACTIONS.USER_PASSWORD_RESET_SUCCESS)).toMatchObject({
        passwordResetPending: false,
        passwordResetSuccess: true,
      });
      expect(act(started, ACTIONS.USER_PASSWORD_RESET_FAILURE, { error: "No such email" })).toMatchObject({
        passwordResetPending: false,
        passwordResetError: "No such email",
      });
    });

    it("tracks setting a password: pending, then success or the error", () => {
      const started = act(init(), ACTIONS.USER_PASSWORD_SET_STARTED);
      expect(started).toMatchObject({ passwordSetPending: true, passwordSetSuccess: false });
      expect(act(started, ACTIONS.USER_PASSWORD_SET_SUCCESS)).toMatchObject({
        passwordSetPending: false,
        passwordSetSuccess: true,
      });
      expect(act(started, ACTIONS.USER_PASSWORD_SET_FAILURE, { error: "Too short" })).toMatchObject({
        passwordSetPending: false,
        passwordSetError: "Too short",
      });
    });

    it("clears both flows", () => {
      let state = act(act(init(), ACTIONS.USER_PASSWORD_RESET_STARTED), ACTIONS.USER_PASSWORD_RESET_SUCCESS);
      state = act(act(state, ACTIONS.USER_PASSWORD_SET_STARTED), ACTIONS.USER_PASSWORD_SET_SUCCESS);
      expect(act(state, ACTIONS.USER_PASSWORD_SET_CLEAR)).toMatchObject({
        passwordResetSuccess: false,
        passwordResetPending: false,
        passwordResetError: null,
        passwordSetPending: false,
        passwordSetSuccess: false,
      });
    });

    it("notes that the account already has a password", () => {
      expect(act(init(), ACTIONS.USER_PASSWORD_EXISTS).passwordExistsForUser).toBe(true);
    });
  });
});
