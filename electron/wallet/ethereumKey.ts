// The Ethereum account of the desktop wallet: the key that holds USDT, USDC and wLBC.
//
// It comes from the same recovery phrase as the LBC keys, so one backup covers both:
//   lbry   the phrase's LBRY seed (PBKDF2, salt "lbryum")   -> BIP32 root -> m/44'/60'/0'/0/0
//   bip44  the phrase's BIP39 seed (with the passphrase)     -> BIP32 root -> m/44'/60'/0'/0/0
// A bip44 wallet's account is the one MetaMask and other wallets show for the same phrase. A lbry wallet's is
// not: those wallets do not read LBRY phrases, so its account is restored with this app or from its private key.
import { HDKey } from "@scure/bip32";
import { computeAddress } from "ethers";
import { toHex } from "../../extras/lbc/encoding/bytes";
import type { DerivationScheme } from "../../extras/lbc/keys/hd";
import { bip39Seed, lbrySeed } from "../../extras/lbc/keys/mnemonic";

export const ETHEREUM_PATH = "m/44'/60'/0'/0/0";

/** The private key of the wallet's Ethereum account. The caller wipes it. */
export function deriveEthereumKey(phrase: string, scheme: DerivationScheme, passphrase?: string): Uint8Array {
  const seed = scheme === "lbry" ? lbrySeed(phrase) : bip39Seed(phrase, passphrase ?? "");
  let root: HDKey | null = null;
  let child: HDKey | null = null;
  try {
    root = HDKey.fromMasterSeed(seed);
    child = root.derive(ETHEREUM_PATH);
    if (!child.privateKey) throw new Error("No Ethereum key could be derived from the recovery phrase.");
    return Uint8Array.from(child.privateKey);
  } finally {
    seed.fill(0);
    root?.wipePrivateData();
    child?.wipePrivateData();
  }
}

/** The address of a private key, with its EIP-55 checksum. */
export function ethereumAddressOf(privateKey: Uint8Array): string {
  return computeAddress("0x" + toHex(privateKey));
}

/** The address of the wallet's Ethereum account. Nothing secret is kept. */
export function deriveEthereumAddress(phrase: string, scheme: DerivationScheme, passphrase?: string): string {
  const key = deriveEthereumKey(phrase, scheme, passphrase);
  try {
    return ethereumAddressOf(key);
  } finally {
    key.fill(0);
  }
}
