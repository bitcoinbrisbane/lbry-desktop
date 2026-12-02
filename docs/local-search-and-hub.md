# Running search and the hub on your own computer

By default the app depends on servers run by other people for two different jobs. You can replace either one, or both.

| Job | Default | What replaces it | Weight |
| --- | --- | --- | --- |
| Search box (text search) | Lighthouse | [lbry-search](https://github.com/bitcoinbrisbane/lbry-search) | Light: one SQLite file, no Elasticsearch |
| Everything else read from the chain: browsing, `claim_search`, resolving names, wallet balance | A hub from the wallet server list | A hub you run | Heavy: see below |

Which one you need depends on what you want to stop depending on. Most people who want "no third-party search" only need the first.

## What is in use right now

Settings → System shows both.

- **Wallet server** says `Using host:port.` for the hub the daemon is using, and `a hub on this computer` when that is localhost. It says `No wallet server is answering.` when none of the listed hubs answers. This needs the Go daemon (it reports `status.wallet.active_server`); the Python daemon does not report it, so nothing extra is shown.
- **Search server** shows whether Lighthouse or lbry-search is selected, and the lbry-search URL.

## Search: lbry-search

lbry-search follows an LBRY full node ([lbcd](https://github.com/lbryio/lbcd)) into one SQLite file and answers searches from it with Lighthouse's API.

1. Run an lbcd node with its RPC server on (`rpcuser`, `rpcpass`, and `notls=1` for plain HTTP on localhost).
2. Build and run the indexer and the server, as in the [lbry-search README](https://github.com/bitcoinbrisbane/lbry-search#run):

   ```sh
   make
   ./bin/lbry-indexer -db lbry-search.db -rpc http://127.0.0.1:9245 -rpcuser lbry -rpcpass …
   ./bin/lbry-search  -db lbry-search.db -addr :8080
   ```

   The indexer reads from genesis, so the first run takes a while. The server can run while it catches up.
3. In the app, open Settings → System → Search server, choose **lbry-search**, and enter the GraphQL URL, for example `http://127.0.0.1:8080/graphql`.
4. Check it: search for something. Opening the URL in a browser shows GraphiQL, and `http://127.0.0.1:8080/status` answers with the indexed height.

Choose **Lighthouse** again to go back. If the URL is set but nothing is listening, search does not work, so switch back or start the server.

## The hub

A hub is the wallet server: it holds an index of the whole chain and answers the daemon's `claim_search`, `resolve` and balance calls. The Go daemon reads the list in its `lbryum_servers` setting and uses the first one that answers, trying the one that answered last first. A hub that does not answer is skipped for five minutes.

### Use a hub that is running somewhere

- In the app: Settings → System → Wallet server → **Use custom wallet servers**, then add the host and port (for a hub on this computer, `localhost` and `50001`). The card shows `Using localhost:50001, a hub on this computer.` once it is in use.
- With the daemon directly: `settings_set lbryum_servers '["localhost:50001"]'`. It takes effect on the next request, and `settings_clear lbryum_servers` goes back to the default list.

Add more than one to get failover.

### Run a hub yourself

The hub is [lbryio/hub](https://github.com/lbryio/hub) (also at [LBRYFoundation/hub](https://github.com/LBRYFoundation/hub)). It is three services:

- `scribe` builds a RocksDB index of the chain, reading from lbcd (or lbrycrd).
- `scribe-elastic-sync` keeps an Elasticsearch index of claim metadata.
- `herald` is the server the daemon talks to, on port 50001.

It needs lbcd and Elasticsearch running as well. The project's [setup guide](https://lbry.tech/tutorials/setup-hub) and the compose files in its `docker/` folder are the place to start. Be aware of the size: the project's own guidance is on the order of 300 GB of fast storage (NVMe), 64 GB of RAM and 12 fast cores for one machine, and the figures in the older guides are from 2022, so the chain is larger now. Check the current repository before planning.

This is not something the app starts for you, and it is not needed for lbry-search. It is for people who already run one, or who want to run the whole stack.

## Which should I do?

- Want search that does not depend on Lighthouse: run **lbry-search**.
- Want to stop depending on community hubs, or one of them is down: add a second hub, or **run a hub**.
- Just want to see what is being used: Settings → System.

Tracked in [#849](https://github.com/bitcoinbrisbane/lbry-desktop/issues/849).
