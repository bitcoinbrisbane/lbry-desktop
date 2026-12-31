// The renderer's side of the main-process wallet (electron/wallet). Every wallet:* channel answers
// { ok, result } or { ok: false, error: { name, message } }; this turns that back into a resolved or
// rejected promise.
type IpcInvoker = { invoke(channel: string, ...args: any[]): Promise<any> };

export async function walletCall(ipc: IpcInvoker, channel: string, ...args: any[]): Promise<any> {
  const reply = await ipc.invoke(channel, ...args);
  if (reply && reply.ok) return reply.result;
  const error = new Error((reply && reply.error && reply.error.message) || "The wallet did not answer.");
  error.name = (reply && reply.error && reply.error.name) || "WalletError";
  throw error;
}

// Daemon methods the local wallet answers instead of the daemon, and the channel behind each.
export const LOCAL_WALLET_METHODS: Record<string, string> = {
  address_unused: "wallet:addressUnused",
  address_list: "wallet:addressList",
  account_list: "wallet:accountList",
  wallet_balance: "wallet:balance",
  wallet_send: "wallet:send",
};

type Registry = { setOverride(name: string, method: (params: any) => Promise<any>): void };

export function installLocalWalletMethods(lbry: Registry, ipc: IpcInvoker) {
  Object.keys(LOCAL_WALLET_METHODS).forEach((method) => {
    const channel = LOCAL_WALLET_METHODS[method];
    lbry.setOverride(method, (params) => walletCall(ipc, channel, params));
  });
}

// The wallet's own operations, for the UI that creates, imports and unlocks it.
export const localWallet = (ipc: IpcInvoker) => ({
  status: () => walletCall(ipc, "wallet:status"),
  create: (options: { password: string; name?: string; words?: 12 | 24 }) => walletCall(ipc, "wallet:create", options),
  import: (options: { password: string; mnemonic: string; name?: string; scheme?: "lbry" | "bip44" }) =>
    walletCall(ipc, "wallet:import", options),
  findLbrynet: () => walletCall(ipc, "wallet:findLbrynet"),
  importLbrynet: (password: string) => walletCall(ipc, "wallet:importLbrynet", password),
  unlock: (password: string) => walletCall(ipc, "wallet:unlock", password),
  lock: () => walletCall(ipc, "wallet:lock"),
  reveal: (password: string) => walletCall(ipc, "wallet:reveal", password),
  changePassword: (oldPassword: string, newPassword: string) =>
    walletCall(ipc, "wallet:changePassword", oldPassword, newPassword),
  // The wallet's Ethereum account: its address and what it holds (USDT, USDC, wLBC and ETH for fees).
  ethereum: () => walletCall(ipc, "wallet:ethereum"),
  // The Ethereum nodes the balances are read from: the user's own, or the free defaults when there are none.
  ethereumNodes: () => walletCall(ipc, "wallet:ethereumNodes"),
  setEthereumNodes: (urls: string[]) => walletCall(ipc, "wallet:setEthereumNodes", urls),
  // Buying LBC with the account's USDT: a price, then the purchase, which goes on in the main process.
  buyQuote: (params: { usdt: string; slippageBps?: number }) => walletCall(ipc, "wallet:buyQuote", params),
  buyStart: (params: { usdt: string; minLbcRaw: string; expectedLbc?: string }) =>
    walletCall(ipc, "wallet:buyStart", params),
  buyConvert: () => walletCall(ipc, "wallet:buyConvert"),
  buys: () => walletCall(ipc, "wallet:buys"),
  buysRefresh: () => walletCall(ipc, "wallet:buysRefresh"),
});
