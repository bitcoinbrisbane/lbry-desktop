# Seeder sidecar (TEMPORARY)

A stopgap. The Go daemon (`LBRYFoundation/lbry-daemon`) is getting the same features, and this folder is **deleted once
they ship**. It exists so users can seed LBRY content from the desktop app without waiting for those PRs. The code
starts from the daemon PRs and is copied in, because the daemon's module path (`lbry/daemon`) cannot be imported.

Tracking and the removal checklist: bitcoinbrisbane/lbry-desktop#814.

| Here | Replaced by (daemon) |
| --- | --- |
| `blobstore/` | #804 (lbry-daemon PR 47) |
| `nodeid/` | #805 (lbry-daemon PR 48) |

To remove it: delete this folder, its CI workflow (`.github/workflows/sidecar.yml`) and packaging, remove its start and
stop from the app, and point the settings UI at the daemon's RPC. The app will reach it through `seeder:*` channels named
after the daemon's RPCs, so the UI should not change.

```
cd sidecar/seeder && go test ./... -race
```
