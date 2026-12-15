# Backup sidecar (TEMPORARY)

A stopgap. The Go daemon (`LBRYFoundation/lbry-daemon`) is getting `wallet_export` and `wallet_import` (PR 56,
bitcoinbrisbane/lbry-desktop#857), and this folder is **deleted once they ship**. It exists so people can back up and
move to another device from the desktop app without waiting for those PRs. The code starts from the daemon's and is
copied in, because the daemon's module path (`lbry/daemon`) cannot be imported.

Tracking and the removal checklist: bitcoinbrisbane/lbry-desktop#858.

| Here | Replaced by (daemon) |
| --- | --- |
| `walletdata/` (merge into a wallet file) | `wallet.Import` and `wallet_import` (PR 56) |
| `archive/` (backup file, passphrase and PGP encryption) | the daemon's encryption option (#857, next PR) |
| `keyserver/` (public key lookup) | the same, in the daemon |
| `run/`, `cmd/backup/` | the daemon's RPCs |
| `crypto/` | `lbry-daemon/crypto` |

## What it does

A one-shot program: `backup <command>` reads one JSON request on standard input and writes one JSON answer,
`{"ok": true, "result": ...}` or `{"ok": false, "error": "..."}`. Secrets are only in the request, never in arguments,
and none is kept or written to a file.

| Command | Request | Does |
| --- | --- | --- |
| `export` | `wallet_path`, `out_path`, `settings` (the device-only settings, as JSON), `encryption` (`mode` `none`, `passphrase` or `pgp`; `passphrase`; `public_keys`) | Writes the backup file, `0600`, atomically |
| `inspect` | `path` | Says whether a backup is encrypted, and what opens it (`passphrase` or `key`) |
| `import` | `wallet_path`, `in_path`, `passphrase`, `private_key`, `key_passphrase`, `wallet_password` | Merges the backup's wallet into the wallet file, and returns the device-only settings for the app to apply |
| `lookup-key` | `query` (email or fingerprint), `keyserver` | Fetches one public key over HKP and checks it |

- **The backup** is JSON: `{format, version, created, wallet, settings}`. The wallet is the wallet file as it is on
  disk, so an encrypted wallet is backed up encrypted.
- **Encrypted backups** are ASCII-armored OpenPGP messages, for a passphrase or for one or more public keys, so
  `gpg --decrypt` opens either. Importing one with a private key takes the key and its passphrase for that one call.
- **Merge** is the SDK's `wallet_import`: accounts the wallet lacks (by public key) are added, preferences are taken
  when newer, nothing else is touched (including fields this program does not know), and nothing changes unless all of
  it applies. Encrypted accounts in the backup need `wallet_password`. Accounts are refused into a wallet that is
  itself encrypted.
- **Key server:** only asked when the person chose PGP and typed an email or fingerprint. It must be `https` (or this
  computer), the answer must be exactly one key, not expired or revoked, able to encrypt, and with the fingerprint that
  was asked for. The app shows the fingerprint for confirmation before using it.

## Removal

Delete this folder, its CI workflow and packaging, `electron/backup/`, and point the Settings → Account card at the
daemon's `wallet_export` and `wallet_import`. Keep the device-only settings bundle (it is app state), moving it out of
here. See #858.
