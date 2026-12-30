// A daemon that has no wallet file yet answers every wallet call with this error. lbrynet made a wallet on
// its first start; the Go daemon does not. On a new computer that is the normal state, not a fault: the app
// starts without a wallet, and Your Wallet offers to set one up.
export function isNoWalletError(error: unknown): boolean {
  const message = String((error && (error as { message?: unknown }).message) || error || "");
  return /wallet does not exist/i.test(message);
}
