# Seeder (TEMPORARY)

A stopgap. The daemon (`LBRYFoundation/lbry-daemon`) is getting the same features, and this folder is **deleted once
they ship**. It exists so users can seed LBRY content from the desktop app without waiting for those PRs.

Tracking and the removal checklist: bitcoinbrisbane/lbry-desktop#814.

| Here | Replaced by (daemon) |
| --- | --- |
| `blobStore.ts` | #804 (lbry-daemon PR 47) |

To remove it: delete this folder and `ui/__tests__/electron/seeder*.test.ts`, remove the `seeder:*` registration from
`electron/index.ts`, and point the settings UI at the daemon's RPC. The renderer talks to this through `seeder:*`
channels named after the daemon's RPCs, so the UI should not change.
