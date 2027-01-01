<img width="40%" src="https://miro.medium.com/max/5198/1*bTVuL2THG_0mpwmE-n7Ezg.png" />

# LBRY Desktop

A desktop app for browsing and publishing on the [LBRY](https://lbry.org) network. It's the
[LBRY daemon](https://github.com/lbryio/lbry-sdk) with a user interface, built with
[Electron](https://www.electronjs.org/).

This is [Bitcoin Brisbane](https://github.com/bitcoinbrisbane)'s fork of
[lbryio/lbry-desktop](https://github.com/lbryio/lbry-desktop), which has had no changes merged since
April 2023. We follow the [LBRY Foundation's fork](https://github.com/LBRYFoundation/lbry-desktop)
and send our changes there as well.

<a href="https://github.com/bitcoinbrisbane/lbry-desktop/actions/workflows/deploy.yml?query=branch%3Amaster" title="Build status on master"><img alt="Build status" src="https://github.com/bitcoinbrisbane/lbry-desktop/actions/workflows/deploy.yml/badge.svg?branch=master"></a>
<a href="https://codecov.io/gh/bitcoinbrisbane/lbry-desktop" title="Test coverage on master"><img alt="Coverage" src="https://codecov.io/gh/bitcoinbrisbane/lbry-desktop/branch/master/graph/badge.svg"></a>
<a href="LICENSE" title="MIT licensed"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>

![App GIF](https://spee.ch/ba/lbry-joule.gif)

## Contents

1. [What's different in this fork](#whats-different-in-this-fork)
2. [Seeding (experimental)](#seeding-experimental)
3. [Roadmap](ROADMAP.md)
4. [Local search and hub](docs/local-search-and-hub.md)
5. [Install](#install)
6. [Running from source](#running-from-source)
7. [Contributing](#contributing)
8. [Security](#security)
9. [License](#license)
10. [Contact](#contact)

## What's different in this fork

- The LBRY Foundation's 2025 build and CI fixes are merged in.
- The codebase is being migrated from [Flow](https://flow.org/) to
  [TypeScript](https://www.typescriptlang.org/) ([#618](https://github.com/bitcoinbrisbane/lbry-desktop/issues/618)).
  The build compiles TypeScript today; new code should be written in TypeScript, and the
  remaining Flow-annotated files are being converted incrementally.
- Open issues from the original tracker are copied here with the
  [`from-lbryio`](https://github.com/bitcoinbrisbane/lbry-desktop/issues?q=label%3Afrom-lbryio) label,
  so they can be worked on.
- A setting to search with [lbry-search](https://github.com/bitcoinbrisbane/lbry-search),
  a self-hosted search index that follows an LBRY full node, instead of Lighthouse
  ([#1](https://github.com/bitcoinbrisbane/lbry-desktop/pull/1)).
- An opt-in [seeder](#seeding-experimental), so people can help keep LBRY content available without relying on
  a few large servers ([#810](https://github.com/bitcoinbrisbane/lbry-desktop/issues/810)).

## Seeding (experimental)

Almost all LBRY content is served from a couple of large servers, because few nodes announce what they hold in the
network's DHT. The app can now help: a small Go program that runs next to the app stores blobs, announces them in the
DHT and serves them to other nodes. It is **off by default**: until you turn it on in Settings it only stores, and
opens no port and announces nothing.

**Settings → Seeding.** Turn on "Help seed LBRY content" and set the most disk space it may use (5 GB to start). It
says which ports it opens (TCP 3334 and UDP 4445) and that other people can reach you only if they are forwarded on
your router. The line under the switch shows what it holds and whether it has joined the network. "Kept available"
lists what you chose to keep.

![Seeding in Settings](docs/seeder/seeding-settings.png)

**Keep available.** On a video's page, next to Share, this fetches the video's blobs from other nodes and keeps them:
they are never removed to make room, even when the disk limit is reached. While it is looking for the video it
shows "Keeping...", and "Keeping... 0/0" means it has not found anyone that holds the video's description yet. It
needs seeding to be on.

![The Keep available button on a video's page](docs/seeder/keep-available-button.png)

**Peers.** The Peers page in the side menu lists the DHT nodes this computer knows and, once seeding is on, the
people who have fetched content from you. The list stays on your computer. (The addresses in this screenshot are
hidden.)

![The Peers page](docs/seeder/peers-page.png)

**Turning it off.** To run the app without a seeder at all, switch on "Turn the seeder off" in Settings → Seeding, or start
the app with `LBRY_NO_SEEDER=1` (which the setting cannot undo). Nothing is then started, stored or shared, and the
Peers page and the Keep available button are hidden. Content you chose to keep stays on disk. The app still uses the
Python `lbrynet` daemon it ships with unless `LBRY_DAEMON` points at another daemon, so starting without that variable
(for example `yarn dev` from the repository) is how you stay on the Python daemon.

Seeding is temporary code in this app, a stopgap until the [Go daemon](https://github.com/LBRYFoundation/lbry-daemon)
has the same features ([#814](https://github.com/bitcoinbrisbane/lbry-desktop/issues/814)). How it works and how to run it:
[`sidecar/seeder/README.md`](sidecar/seeder/README.md). It has not been tested against the public network at scale:
please report what you see.

## Install

Download the installer for Windows, macOS or Debian-based Linux from this fork's
[releases page](https://github.com/bitcoinbrisbane/lbry-desktop/releases). What changed in each version is in the
[changelog](CHANGELOG.md).

The builds aren't signed, so Windows and macOS may warn you the first time. On macOS, right-click the app
and choose Open.

Coming from the official LBRY app or from 1.0.0? Back up your wallet first, then install the new version
yourself: those versions don't look here for updates.

_If the deb fails to install from the Ubuntu Software Center, install it with `sudo dpkg -i <path to deb>`,
then run `sudo apt-get install -f` to install its dependencies._

_**AppImage on Ubuntu 23.10 or newer:** AppArmor restricts the sandbox Electron needs, so the AppImage
aborts with a "SUID sandbox helper" error ([#660](https://github.com/bitcoinbrisbane/lbry-desktop/issues/660)).
Use the .deb instead (it installs an AppArmor profile), or run
`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` before launching the AppImage._

Community builds. The app's own updater only updates the deb, so update these yourself:

| Flatpak                                              | Arch                                                              | Nixpkgs                                                                            | ARM/ARM64                                    |
| ---------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------- |
| [Flathub](https://flathub.org/apps/io.lbry.lbry-app) | [AUR package](https://aur.archlinux.org/packages/lbry-desktop-bin) | [Nixpkgs](https://search.nixos.org/packages?channel=unstable&show=lbry&query=lbry) | [Build guide](https://odysee.com/@LBRYarm:5) |

_Coming from a deb install? These keep their data somewhere else, so you'll need to
[move your data](https://lbry.com/faq/backup-data)._

## Running from source

You need [Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org/en/download/) 20 or newer,
and Yarn through [Corepack](https://nodejs.org/api/corepack.html) (`corepack enable`), which uses the
Yarn version this repo pins.

1. Clone this repository: `git clone https://github.com/bitcoinbrisbane/lbry-desktop`
2. `cd lbry-desktop`
3. Get the daemon's source next to it, and [Go](https://go.dev/dl/) to build it:
   `git clone https://github.com/LBRYFoundation/lbry-daemon ../lbry-daemon`
4. Install the dependencies: `yarn`. This also builds the daemon into `static/daemon`.
5. Run the app: `yarn dev`

`yarn build` builds the production app into `dist/` with [electron-builder](https://www.electron.build/).

**Linux:** on recent Ubuntu, Electron stops at startup with "The SUID sandbox helper binary was found,
but is not configured correctly". Give its sandbox helper the permissions it asks for, and again after
each `yarn` install:

```sh
sudo chown root:root node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

#### Resetting your packages

If the app isn't building, or `yarn` commands aren't working, reset your `node_modules`:
`rm -r node_modules && yarn`, or `del /s /q node_modules && yarn` on Windows.

If you _really_ think something has gone wrong, you can clear everything that doesn't match the repo
with `git reset --hard HEAD && git clean -fxd && git pull -r`.

## Contributing

Bug reports, fixes and feedback are welcome: open an
[issue](https://github.com/bitcoinbrisbane/lbry-desktop/issues) or a
[pull request](https://github.com/bitcoinbrisbane/lbry-desktop/pulls). See
[CONTRIBUTING.md](CONTRIBUTING.md) for how.

## Security

Please don't report security problems in public issues. Report them privately through this
repository's [Security tab](https://github.com/bitcoinbrisbane/lbry-desktop/security/advisories/new).
See [SECURITY.md](SECURITY.md) for what to include and what's in scope.

## Acknowledgements

- The seed phrase utilities in `ui/util/wallet/mnemonic.ts` are vendored from
  [lBC-wallet-with-mining-ability](https://github.com/mnaghshvarian/lBC-wallet-with-mining-ability)
  by [@mnaghshvarian](https://github.com/mnaghshvarian) (MIT), via our
  [fork](https://github.com/bitcoinbrisbane/lBC-wallet-with-mining-ability). Thank you!

## License

MIT. See [LICENSE](LICENSE).

## Contact

This fork is maintained by [Bitcoin Brisbane](https://github.com/bitcoinbrisbane). For anything else,
open an [issue](https://github.com/bitcoinbrisbane/lbry-desktop/issues).
