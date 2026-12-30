// A new computer on the Go daemon has no wallet file, and every preference call fails with "Wallet does not
// exist." That must not become the "There is a bug... somewhere" screen (SYNC_FATAL_ERROR).
jest.mock("lbry", () => ({
  __esModule: true,
  default: { preference_get: jest.fn(), preference_set: jest.fn() },
}));
jest.mock("lbryinc", () => ({ Lbryio: {} }));
jest.mock("comments", () => ({ __esModule: true, default: {} }));
jest.mock("redux/actions/wallet", () => ({ doWalletEncrypt: jest.fn(), doWalletDecrypt: jest.fn() }));
jest.mock("redux/actions/app", () => ({ doAnalyticsTagSync: jest.fn(), doHandleSyncComplete: jest.fn() }));
jest.mock("homepages", () => ({}), { virtual: true });
jest.mock("util/saved-passwords", () => ({ getSavedPassword: jest.fn() }));

import * as ACTIONS from "constants/action_types";
import Lbry from "lbry";
import { doPreferenceGet, doPreferenceSet } from "redux/actions/sync";
import { isNoWalletError } from "util/no-wallet";

const lbry = Lbry as any;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const noWallet = { code: 400, message: "Wallet does not exist." };

describe("preferences without a wallet", () => {
  beforeEach(() => jest.resetAllMocks());

  it("recognises the daemon's error, as an Error, an object or a string", () => {
    expect(isNoWalletError(new Error("Wallet does not exist."))).toBe(true);
    expect(isNoWalletError(noWallet)).toBe(true);
    expect(isNoWalletError("wallet does not exist")).toBe(true);
    expect(isNoWalletError(new Error("Wallet is locked."))).toBe(false);
    expect(isNoWalletError(undefined)).toBe(false);
  });

  it("reads no preferences, and is not a fatal error", async () => {
    lbry.preference_get.mockRejectedValue(noWallet);
    const dispatch = jest.fn();
    const success = jest.fn();
    const fail = jest.fn();
    await (doPreferenceGet("shared", success, fail) as any)(dispatch);
    expect(success).toHaveBeenCalledWith(null);
    expect(fail).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("still treats any other read failure as fatal", async () => {
    const error = new Error("connection refused");
    lbry.preference_get.mockRejectedValue(error);
    const dispatch = jest.fn();
    const success = jest.fn();
    const fail = jest.fn();
    await (doPreferenceGet("shared", success, fail) as any)(dispatch);
    expect(success).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledWith(error);
    expect(dispatch).toHaveBeenCalledWith({ type: ACTIONS.SYNC_FATAL_ERROR, error });
  });

  it("does not save, and is not a fatal error", async () => {
    lbry.preference_set.mockRejectedValue(noWallet);
    const dispatch = jest.fn();
    const success = jest.fn();
    const fail = jest.fn();
    (doPreferenceSet("shared", { a: 1 }, "0.1", success, fail) as any)(dispatch);
    await flush();
    expect(success).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("still treats any other save failure as fatal", async () => {
    const error = new Error("disk full");
    lbry.preference_set.mockRejectedValue(error);
    const dispatch = jest.fn();
    (doPreferenceSet("shared", { a: 1 }, "0.1", undefined, undefined) as any)(dispatch);
    await flush();
    expect(dispatch).toHaveBeenCalledWith({ type: ACTIONS.SYNC_FATAL_ERROR, error });
  });
});
