# Seeder launcher (TEMPORARY)

Starts and stops the Go seeder sidecar (`sidecar/seeder`) and talks to it. **Deleted with the sidecar** once the daemon
has its own seeder (`blob_*` RPCs, #808). Tracking and the removal checklist: bitcoinbrisbane/lbry-desktop#814.

| File | Does |
| --- | --- |
| `client.ts` | JSON-RPC over HTTP with basic auth, main process only |
| `process.ts` | finds the binary, starts it, stops it |
| `ipc.ts` | the `seeder:*` channels the renderer uses |
| `settings.ts`, `controller.ts` | the person's choices (seeding on or off, disk limit), kept in `seeder/settings.json`, and the restart when they change. Serving is off until they turn it on |

The seeder is optional: with no binary the app runs without it, and a seeder that fails never quits the app.
Point `LBRY_SEEDER` at a built binary to use one in development (`cd sidecar/seeder && go build -o seeder ./cmd/seeder`).

To remove it: delete this folder and `ui/__tests__/electron/seeder*.test.ts`, remove the seeder lines from
`electron/index.ts`, and point the settings UI (`ui/component/settingSeeder`, `ui/util/seeder.ts`) at the daemon's RPC and settings.
