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
| `dht/`, `announce/` | #806 and #807 (DHT announce, store and peer lookup) |
| `blobclient/`, `pin/` | #807 (find peers) and #808 (pinning) |
| `reflector/` | #809 (reflector client) |

To remove it: delete this folder, its CI workflow (`.github/workflows/sidecar.yml`) and packaging, remove its start and
stop from the app, and point the settings UI at the daemon's RPC. The app will reach it through `seeder:*` channels named
after the daemon's RPCs, so the UI should not change.

## Building it into the app

`yarn build:seeder` (also run by `yarn`) builds it into `static/daemon/seeder`, next to `lbrynet`, and packaging ships it
from there. Without Go it is skipped and the app runs without a seeder; CI builds it with `--require`, so a release always
has it. See `build/buildSeeder.js`.

## Serving blobs to other nodes

`--blob-listen 0.0.0.0:3334` serves the blobs it holds in the blob exchange protocol (disk only, it never fetches for a
peer). It is **off unless set**, because it opens a port to the internet. The app sets it (with `--dht-listen`) only when the person turns on "Help seed LBRY content" in Settings. `status` shows
whether it is serving and how much it has served.

## Joining the DHT

`--dht-listen 0.0.0.0:4445` joins the LBRY DHT, so other nodes can find the blobs it serves: it announces every blob it
holds to the nodes nearest each hash, once an hour (nodes forget an announcement after a day), and it stores the
announcements other nodes send it. It **needs `--blob-listen`** and is **off unless set**, because it makes this node
known to the whole network. The port is not 4444, which the Go daemon uses. `--dht-seeds` changes the nodes it starts from;
`--dht-allow-private` accepts loopback and private addresses, for a private network or a test (otherwise a peer could
point others at an address inside someone's network).

Defences on the UDP port: a worker limit, a rate limit per address, datagram size and bencode depth limits, tokens bound to
the asker's address and node id, limits on what it stores (in all, per blob, per address), expiry after 24 hours, and
answers are accepted only from the node that was asked. `status` shows the DHT's nodes known, announcements stored,
blobs announced and the last round.

## Pinning

`blob_pin` with an `sd_hash` fetches that stream's blobs from other nodes and keeps them, so they are served (and, in the
next hourly round, announced). It returns at once with a job; `blob_pin_list` shows each job's progress (`state`,
`total`, `have`, `failed`, `bytes`). It reads the stream descriptor, refuses a stream larger than the disk limit, finds
peers for each blob through the DHT (the peer that served the previous blob is tried first), and checks the length and
SHA-384 of every blob before it is stored. It needs seeding to be on, because the DHT is how peers are found. Optional
`peers` (`host:port`) are tried first; the app does not pass any. At most 4 jobs run at once, 8 peers are tried for a
blob and a job gives up after 2 hours.

Pinned blobs are never evicted. A pin is recorded before the blobs are fetched (in `seeder_pins.json` next to the blob
directory, so it survives a restart) and its blobs are protected as they arrive. Pinned content may not take more than the
disk limit: a pin that would is refused, and a blob that no longer fits beside the pins is refused rather than stored over
the limit. `blob_unpin` (`sd_hash`) makes a stream's blobs evictable again and deletes nothing; `blob_pinned` lists the
pinned streams; `blob_delete` refuses a pinned blob; `status` shows `pinned` and `pinned_bytes`. If the limit is later set
below the pinned size, the pins win and the store stays over the limit until something is unpinned.

## Peers

`peers` lists, for the app's Peers page, the nodes in the DHT's routing table (at most 200, the most recently heard from
first) and the peers that have connected for blobs (by address, with connections, blobs and bytes; at most 200 kept in
memory, never written to disk). Both are for the person who runs the node and go nowhere else.

## Reflecting

`blob_reflect` with an `sd_hash` pushes a stream this computer holds to the reflector servers named by `--reflectors`
(`host:port`, comma separated; **none by default, so nothing is sent to anyone unless the flag is set and the method is
called**). It speaks the reflector protocol of lbry-sdk (version 1): a handshake, the descriptor, then only the blobs the
server asks for that belong to the stream. It returns a job; `blob_reflect_list` shows each server's `state`, `sent`,
`skipped` and `bytes`. The app does not set `--reflectors` yet, so the feature is inactive there until a setting
chooses the servers. The handshake was checked against `reflector.lbry.com:5566` (it answers `{"version":1}`); nothing was
uploaded there.

## Reachability

`status` has a `reachability` section for each port (`tcp` for blobs, `udp` for the DHT): `off` (not open), `reachable`
(something from outside reached it in the last 24 hours) or `unknown` (open, but nothing from outside has reached it
yet). It is judged only from what actually arrived, so it never says a port is closed: nobody may have tried.

- **UDP:** a DHT request from an address this node had not sent anything to. A reply to something we sent could come back
  through a hole our own traffic opened, so it proves nothing; a request from a stranger cannot. (UDP addresses can be
  forged, so this is a hint, not proof.)
- **TCP:** a blob connection from a public address (not loopback, private or link-local, unless `--dht-allow-private`
  says the network is private).

## Running it

```
cd sidecar/seeder && go build -o seeder ./cmd/seeder
ADMIN_USERNAME=lbry ADMIN_PASSWORD=... ./seeder --blob-dir /path/to/blobfiles --max-bytes 5000000000
```

It listens on `127.0.0.1:5281` (loopback only, it refuses anything else) and answers JSON-RPC 2.0 over POST with HTTP
basic auth. It will not start without `ADMIN_USERNAME` and `ADMIN_PASSWORD`. Methods: `status`, `blob_list`
(`page`, `page_size`), `blob_delete` (`blob_hash`), `blob_clean`, `blob_pin`, `blob_pin_list`, `blob_unpin`, `blob_pinned`, `blob_reflect`, `blob_reflect_list`, `peers` (see below), `stop`. Its node ID is kept in `seeder_node_id` next to
the blob directory, so it never clashes with the daemon's `dht_node_id`. With `--exit-with-parent` it quits when its
standard input closes, which is how it goes when the app that started it crashes.

```
cd sidecar/seeder && go test ./... -race
```
