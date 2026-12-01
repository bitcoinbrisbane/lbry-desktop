// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
import path from "path";
const { seederBuildPlan } = require("../../../build/buildSeeder.js");

const ROOT = path.join("/repo");

describe("seederBuildPlan", () => {
  it("builds into static/daemon, next to lbrynet, from the sidecar module", () => {
    const plan = seederBuildPlan({}, "linux", "x64", ROOT);
    expect(plan.output).toBe(path.join(ROOT, "static", "daemon", "seeder"));
    expect(plan.cwd).toBe(path.join(ROOT, "sidecar", "seeder"));
    expect(plan.args).toEqual(["build", "-trimpath", "-ldflags", "-s -w", "-o", plan.output, "./cmd/seeder"]);
  });

  it("is static and targets the platform and architecture", () => {
    expect(seederBuildPlan({}, "linux", "x64", ROOT).env).toMatchObject({
      CGO_ENABLED: "0",
      GOOS: "linux",
      GOARCH: "amd64",
    });
    expect(seederBuildPlan({}, "darwin", "arm64", ROOT).env).toMatchObject({ GOOS: "darwin", GOARCH: "arm64" });
    expect(seederBuildPlan({}, "darwin", "x64", ROOT).env).toMatchObject({ GOOS: "darwin", GOARCH: "amd64" });
  });

  it("names the Windows binary seeder.exe", () => {
    const plan = seederBuildPlan({}, "win32", "x64", ROOT);
    expect(plan.output).toBe(path.join(ROOT, "static", "daemon", "seeder.exe"));
    expect(plan.env.GOOS).toBe("windows");
  });

  it("builds for another platform with TARGET, as downloadDaemon does", () => {
    const plan = seederBuildPlan({ TARGET: "mac" }, "linux", "x64", ROOT);
    expect(plan.env.GOOS).toBe("darwin");
    expect(seederBuildPlan({ TARGET: "windows" }, "linux", "x64", ROOT).output).toMatch(/seeder\.exe$/);
    expect(seederBuildPlan({ TARGET: "linux", TARGET_ARCH: "arm64" }, "darwin", "x64", ROOT).env.GOARCH).toBe("arm64");
  });

  it("keeps the caller's environment", () => {
    expect(seederBuildPlan({ PATH: "/bin", HOME: "/h" }, "linux", "x64", ROOT).env).toMatchObject({
      PATH: "/bin",
      HOME: "/h",
    });
  });

  it("refuses a platform or architecture it does not know", () => {
    expect(() => seederBuildPlan({}, "freebsd", "x64", ROOT)).toThrow(/Unknown platform/);
    expect(() => seederBuildPlan({}, "linux", "ia32", ROOT)).toThrow(/Unknown architecture/);
  });
});
