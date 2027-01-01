import path from "path";
const { daemonBuildPlan, sourceProblem } = require("../../../build/buildDaemon.js");

const ROOT = path.join("/work", "lbry-desktop");

describe("daemonBuildPlan", () => {
  it("builds the checkout next to the repository into static/daemon", () => {
    const plan = daemonBuildPlan({}, "linux", "x64", ROOT);
    expect(plan.cwd).toBe(path.join("/work", "lbry-daemon"));
    expect(plan.output).toBe(path.join(ROOT, "static", "daemon", "lbry-daemon"));
    expect(plan.args).toEqual(["build", "-trimpath", "-ldflags", "-s -w", "-o", plan.output, "."]);
  });

  it("builds the source LBRY_DAEMON_SRC names, relative to the repository or absolute", () => {
    expect(daemonBuildPlan({ LBRY_DAEMON_SRC: "vendor/daemon" }, "linux", "x64", ROOT).cwd).toBe(
      path.join(ROOT, "vendor", "daemon")
    );
    expect(daemonBuildPlan({ LBRY_DAEMON_SRC: "/src/daemon" }, "linux", "x64", ROOT).cwd).toBe(
      path.resolve("/src/daemon")
    );
  });

  it("is static and targets the platform and architecture", () => {
    expect(daemonBuildPlan({}, "linux", "x64", ROOT).env).toMatchObject({
      CGO_ENABLED: "0",
      GOOS: "linux",
      GOARCH: "amd64",
    });
    expect(daemonBuildPlan({}, "darwin", "arm64", ROOT).env).toMatchObject({ GOOS: "darwin", GOARCH: "arm64" });
    expect(daemonBuildPlan({ TARGET: "linux", TARGET_ARCH: "arm64" }, "darwin", "x64", ROOT).env).toMatchObject({
      GOOS: "linux",
      GOARCH: "arm64",
    });
  });

  it("names the Windows binary lbry-daemon.exe", () => {
    expect(daemonBuildPlan({}, "win32", "x64", ROOT).output).toBe(
      path.join(ROOT, "static", "daemon", "lbry-daemon.exe")
    );
    expect(daemonBuildPlan({ TARGET: "windows" }, "linux", "x64", ROOT).env.GOOS).toBe("windows");
  });

  it("keeps the caller's environment", () => {
    expect(daemonBuildPlan({ PATH: "/bin" }, "linux", "x64", ROOT).env).toMatchObject({ PATH: "/bin" });
  });

  it("refuses a platform or architecture it does not know", () => {
    expect(() => daemonBuildPlan({}, "sunos", "x64", ROOT)).toThrow(/Unknown platform/);
    expect(() => daemonBuildPlan({}, "linux", "mips", ROOT)).toThrow(/Unknown architecture/);
  });
});

describe("sourceProblem", () => {
  const reads = (content: string | null) => () => {
    if (content === null) throw new Error("ENOENT");
    return content;
  };

  it("takes the daemon's module", () => {
    expect(sourceProblem("/src", reads("module lbry/daemon\n\ngo 1.26\n"))).toBeNull();
  });

  it("says when there is no source", () => {
    expect(sourceProblem("/src", reads(null))).toMatch(/no daemon source at \/src/);
  });

  it("says when the folder is another Go module", () => {
    expect(sourceProblem("/src", reads("module lbry/daemon-tools\n"))).toMatch(/not the daemon's source/);
    expect(sourceProblem("/src", reads("module example.com/seeder\n"))).toMatch(/not the daemon's source/);
  });
});
