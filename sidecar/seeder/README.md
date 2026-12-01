# Seeder sidecar (TEMPORARY)

A stopgap. The Go daemon (`LBRYFoundation/lbry-daemon`) is getting the same features, and this folder is **deleted once
they ship**. It exists so users can seed LBRY content from the desktop app without waiting for those PRs. The code
starts from the daemon PRs and is copied in, because the daemon's module path (`lbry/daemon`) cannot be imported.

Tracking and the removal checklist: bitcoinbrisbane/lbry-desktop#814.

| Here | Replaced by (daemon) |
| --- | --- |
| `blobstore/` | #804 (lbry-daemon PR 47) |
| `nodeid/` | #805 (lbry-daemon PR 48) |
| `rpc/`, `cmd/seeder/` | #808 (the daemon's own `blob_*` RPCs) |
| `peer/` | the daemon's blob server, once #826 is fixed there |

To remove it: delete this folder, its CI workflow (`.github/workflows/sidecar.yml`) and packaging, remove its start and
stop from the app, and point the settings UI at the daemon's RPC. The app will reach it through `seeder:*` channels named
after the daemon's RPCs, so the UI should not change.

## Building it into the app

`yarn build:seeder` (also run by `yarn`) builds it into `static/daemon/seeder`, next to `lbrynet`, and packaging ships it
from there. Without Go it is skipped and the app runs without a seeder; CI builds it with `--require`, so a release always
has it. See `build/buildSeeder.js`.

## Serving blobs to other nodes

`--blob-listen 0.0.0.0:3334` serves the blobs it holds in the blob exchange protocol (disk only, it never fetches for a
peer). It is **off unless set**, because it opens a port to the internet; the app does not set it yet. `status` shows
whether it is serving and how much it has served.

## Running it

```
cd sidecar/seeder && go build -o seeder ./cmd/seeder
ADMIN_USERNAME=lbry ADMIN_PASSWORD=... ./seeder --blob-dir /path/to/blobfiles --max-bytes 5000000000
```

It listens on `127.0.0.1:5281` (loopback only, it refuses anything else) and answers JSON-RPC 2.0 over POST with HTTP
basic auth. It will not start without `ADMIN_USERNAME` and `ADMIN_PASSWORD`. Methods: `status`, `blob_list`
(`page`, `page_size`), `blob_delete` (`blob_hash`), `blob_clean`, `stop`. Its node ID is kept in `seeder_node_id` next to
the blob directory, so it never clashes with the daemon's `dht_node_id`. With `--exit-with-parent` it quits when its
standard input closes, which is how it goes when the app that started it crashes.

```
cd sidecar/seeder && go test ./... -race
```
