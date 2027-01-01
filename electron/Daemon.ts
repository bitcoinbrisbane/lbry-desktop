//@ts-nocheck
import path from "path";
import fs from "fs";
import { spawn, execSync } from "child_process";
import Lbry from "lbry";
import { daemonCredentials, daemonEnvironment } from "./daemonAuth";

export default class Daemon {
  // The Go daemon (LBRYFoundation/lbry-daemon), built into static/daemon by build/buildDaemon.js.
  // LBRY_DAEMON names another binary to start in its place.
  static daemonPath =
    process.env.LBRY_DAEMON ||
    path.join(
      process.env.NODE_ENV === "production" ? path.join(process.resourcesPath, "static") : __static,
      "daemon",
      process.platform === "win32" ? "lbry-daemon.exe" : "lbry-daemon"
    );

  subprocess;
  handlers;

  constructor() {
    this.handlers = [];
  }

  launch() {
    if (!fs.existsSync(Daemon.daemonPath)) {
      console.error(`Daemon error: there is no daemon at ${Daemon.daemonPath}. Build it with "yarn build:daemon".`);
    }
    this.subprocess = spawn(Daemon.daemonPath, ["start"], { env: daemonEnvironment(daemonCredentials()) });
    this.subprocess.stdout.on("data", (data) => console.log(`Daemon: ${data}`));
    this.subprocess.stderr.on("data", (data) => console.error(`Daemon: ${data}`));
    this.subprocess.on("exit", () => this.fire("exit"));
    this.subprocess.on("error", (error) => console.error(`Daemon error: ${error}`));
  }

  quit() {
    Lbry.stop()
      .then()
      .catch(() => {
        if (process.platform === "win32") {
          try {
            execSync(`taskkill /pid ${this.subprocess.pid} /t /f`);
          } catch (error: any) {
            console.error(error.message);
          }
        } else {
          this.subprocess.kill();
        }
      });
  }

  // Follows the publish/subscribe pattern

  // Subscribe method
  on(event: unknown, handler: unknown, context = handler) {
    this.handlers.push({ event, handler: handler.bind(context) });
  }

  // Publish method
  fire(event: unknown, args: unknown) {
    this.handlers.forEach((topic) => {
      if (topic.event === event) topic.handler(args);
    });
  }
}
