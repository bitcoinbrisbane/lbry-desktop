// Builds the LBRY daemon (the Go one, LBRYFoundation/lbry-daemon) into static/daemon/, which the packaging copies
// to resources/static/daemon/ (where electron/Daemon.ts starts it). This replaces downloading the Python lbrynet.
//
// The daemon has no releases to download yet, so it is built from a checkout of its source: the folder named by
// LBRY_DAEMON_SRC, or `lbry-daemon` next to this repository. Whatever is checked out there is what gets built.
//
//   node build/buildDaemon.js            build it, or say why it was skipped (no source, or no Go)
//   node build/buildDaemon.js --require  fail when it cannot be built (CI, so a release never lacks it)
//
// TARGET=mac|windows|linux and TARGET_ARCH build for another platform, as for build/buildSeeder.js.

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const GOOS = { darwin: 'darwin', mac: 'darwin', win32: 'windows', windows: 'windows', linux: 'linux' };
const GOARCH = { x64: 'amd64', amd64: 'amd64', arm64: 'arm64' };
const MODULE = 'lbry/daemon';

// What to build: pure, so it can be tested. Throws for a platform or architecture it does not know.
function daemonBuildPlan(env, platform, arch, root) {
  const target = env.TARGET || platform;
  const goos = GOOS[target];
  if (!goos) throw new Error(`Unknown platform for the daemon: ${target}`);
  const goarch = GOARCH[env.TARGET_ARCH || arch];
  if (!goarch) throw new Error(`Unknown architecture for the daemon: ${env.TARGET_ARCH || arch}`);

  const output = path.join(root, 'static', 'daemon', goos === 'windows' ? 'lbry-daemon.exe' : 'lbry-daemon');
  return {
    cwd: env.LBRY_DAEMON_SRC ? path.resolve(root, env.LBRY_DAEMON_SRC) : path.join(root, '..', 'lbry-daemon'),
    output,
    args: ['build', '-trimpath', '-ldflags', '-s -w', '-o', output, '.'],
    // Static, so it runs on any machine of that platform without a C library.
    env: { ...env, CGO_ENABLED: '0', GOOS: goos, GOARCH: goarch },
  };
}

// Why the folder cannot be built from, or null when it holds the daemon's source.
function sourceProblem(dir, readFile = file => fs.readFileSync(file, 'utf8')) {
  let goMod;
  try {
    goMod = readFile(path.join(dir, 'go.mod'));
  } catch (error) {
    return `there is no daemon source at ${dir}`;
  }
  if (!new RegExp(`^module\\s+${MODULE}\\s*$`, 'm').test(goMod)) {
    return `${dir} is not the daemon's source (its go.mod is not module ${MODULE})`;
  }
  return null;
}

function hasGo(env) {
  const result = spawnSync('go', ['version'], { env, encoding: 'utf8' });
  return !result.error && result.status === 0;
}

function revision(dir) {
  const result = spawnSync('git', ['-C', dir, 'describe', '--always', '--dirty'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : 'unknown revision';
}

function main(argv) {
  const required = argv.includes('--require');
  const root = path.join(__dirname, '..');
  const plan = daemonBuildPlan(process.env, os.platform(), os.arch(), root);

  const skip = reason => {
    const message = `The daemon was not built: ${reason}. The app needs one to run: see "Running from source" in README.md.`;
    if (required) {
      console.error(`\x1b[31merror\x1b[0m ${message}`);
      return 1;
    }
    console.log(`\x1b[33mwarn\x1b[0m ${message}`);
    return 0;
  };

  const problem = sourceProblem(plan.cwd);
  if (problem) return skip(problem);
  if (!hasGo(process.env)) return skip('Go is not installed');

  fs.mkdirSync(path.dirname(plan.output), { recursive: true });
  console.log(
    `\x1b[34minfo\x1b[0m Building the daemon from ${plan.cwd} at ${revision(plan.cwd)} (${plan.env.GOOS}/${plan.env.GOARCH})...`
  );
  const build = spawnSync('go', plan.args, { cwd: plan.cwd, env: plan.env, stdio: 'inherit' });
  if (build.status !== 0) {
    console.error('\x1b[31merror\x1b[0m The daemon did not build.');
    // An optional build must not break `yarn`; a required one must break the release.
    return required ? 1 : 0;
  }
  console.log(`\x1b[34minfo\x1b[0m Built ${path.relative(root, plan.output)}`);
  return 0;
}

module.exports = { daemonBuildPlan, sourceProblem };

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}
