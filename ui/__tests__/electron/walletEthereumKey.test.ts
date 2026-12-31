import crypto from "crypto";
import { HDNodeWallet } from "ethers";
import {
  ETHEREUM_PATH,
  deriveEthereumAddress,
  deriveEthereumKey,
  ethereumAddressOf,
} from "../../../electron/wallet/ethereumKey";

// Published vectors: the BIP39 test phrase, and the phrase of Hardhat's and Foundry's first test account.
const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const JUNK = "test test test test test test test test test test test junk";
// From lbry-sdk's own tests (see ui/__tests__/lbc/keys.test.ts).
const LBRY_SEED = "carbon smart garage balance margin twelve chest sword toast envelope bottom stomach absent";

describe("the wallet's Ethereum account", () => {
  it("is the account other wallets show for a BIP39 phrase", () => {
    expect(deriveEthereumAddress(ABANDON, "bip44")).toBe("0x9858EfFD232B4033E47d90003D41EC34EcaEda94");
    expect(deriveEthereumAddress(JUNK, "bip44")).toBe("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
    expect(Buffer.from(deriveEthereumKey(JUNK, "bip44")).toString("hex")).toBe(
      "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
    );
  });

  it("changes with the BIP39 passphrase", () => {
    const plain = deriveEthereumAddress(ABANDON, "bip44");
    const withPassphrase = deriveEthereumAddress(ABANDON, "bip44", "TREZOR");
    expect(withPassphrase).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(withPassphrase).not.toBe(plain);
    expect(deriveEthereumAddress(ABANDON, "bip44", "")).toBe(plain);
  });

  it("comes from the LBRY seed of a LBRY phrase, worked out here another way", () => {
    // PBKDF2 with the salt "lbryum" is the LBRY seed; ethers derives the path with its own BIP32.
    const seed = crypto.pbkdf2Sync(LBRY_SEED, "lbryum", 2048, 64, "sha512");
    const expected = HDNodeWallet.fromSeed(seed).derivePath(ETHEREUM_PATH).address;
    expect(deriveEthereumAddress(LBRY_SEED, "lbry")).toBe(expected);
    // The scheme decides: the same words read as a LBRY phrase and as BIP39 are two accounts.
    expect(deriveEthereumAddress(ABANDON, "lbry")).not.toBe(deriveEthereumAddress(ABANDON, "bip44"));
  });

  it("gives the address of a key with its checksum", () => {
    const key = Buffer.from("ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", "hex");
    expect(ethereumAddressOf(key)).toBe("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
  });

  it("uses the standard path", () => {
    expect(ETHEREUM_PATH).toBe("m/44'/60'/0'/0/0");
  });
});
