// TEMPORARY: goes with sidecar/seeder, see https://github.com/bitcoinbrisbane/lbry-desktop/issues/814.
//
// Builds the seeder sidecar into static/daemon/, next to lbrynet and headers, which the packaging already copies to
// resources/static/daemon/ (where electron/seeder/process.ts looks for it).
//
//   node build/buildSeeder.js            build it, or say it was skipped when Go is not installed
//   node build/buildSeeder.js --require  fail when it cannot be built (CI, so a release never lacks it)
//
// TARGET=mac|windows|linux builds for another platform, as for build/downloadDaemon.js.

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const GOOS = { darwin: 'darwin', mac: 'darwin', win32: 'windows', windows: 'windows', linux: 'linux' };
const GOARCH = { x64: 'amd64', amd64: 'amd64', arm64: 'arm64' };

// What to build: pure, so it can be tested. Throws for a platform or architecture it does not know.
function seederBuildPlan(env, platform, arch, root) {
  const target = env.TARGET || platform;
  const goos = GOOS[target];
  if (!goos) throw new Error(`Unknown platform for the seeder: ${target}`);
  const goarch = GOARCH[env.TARGET_ARCH || arch];
  if (!goarch) throw new Error(`Unknown architecture for the seeder: ${env.TARGET_ARCH || arch}`);

  const output = path.join(root, 'static', 'daemon', goos === 'windows' ? 'seeder.exe' : 'seeder');
  return {
    cwd: path.join(root, 'sidecar', 'seeder'),
    output,
    args: ['build', '-trimpath', '-ldflags', '-s -w', '-o', output, './cmd/seeder'],
    // Static, so it runs on any machine of that platform without a C library.
    env: { ...env, CGO_ENABLED: '0', GOOS: goos, GOARCH: goarch },
  };
}

function hasGo(env) {
  const result = spawnSync('go', ['version'], { env, encoding: 'utf8' });
  return !result.error && result.status === 0;
}

function main(argv) {
  const required = argv.includes('--require');
  const root = path.join(__dirname, '..');
  const plan = seederBuildPlan(process.env, os.platform(), os.arch(), root);

  if (!hasGo(process.env)) {
    const message = 'Go is not installed, so the seeder was not built. The app runs without it.';
    if (required) {
      console.error(`\x1b[31merror\x1b[0m ${message}`);
      return 1;
    }
    console.log(`\x1b[33mwarn\x1b[0m ${message}`);
    return 0;
  }

  fs.mkdirSync(path.dirname(plan.output), { recursive: true });
  console.log(`\x1b[34minfo\x1b[0m Building the seeder (${plan.env.GOOS}/${plan.env.GOARCH})...`);
  const build = spawnSync('go', plan.args, { cwd: plan.cwd, env: plan.env, stdio: 'inherit' });
  if (build.status !== 0) {
    console.error('\x1b[31merror\x1b[0m The seeder did not build.');
    // An optional build must not break `yarn`; a required one must break the release.
    return required ? 1 : 0;
  }
  console.log(`\x1b[34minfo\x1b[0m Built ${path.relative(root, plan.output)}`);
  return 0;
}

module.exports = { seederBuildPlan };

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}
