// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
import { SeederProcess } from "./process";
import { loadSettings, saveSettings, sanitizeSettings, validateSettings, SeederSettings } from "./settings";
import type { SeederClient } from "./client";

// Owns the seeder program and the person's settings for it: starts it, and restarts it when they change.
export class SeederController {
  settings: SeederSettings;
  private seeder: SeederProcess | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly settingsFile: string,
    private readonly create: (settings: SeederSettings) => SeederProcess,
    private readonly log: (message: string) => void = console.log,
    // LBRY_NO_SEEDER: the seeder never starts, and the setting cannot change that.
    readonly forcedOff: boolean = false
  ) {
    this.settings = loadSettings(settingsFile);
  }

  // Null when there is no seeder running, for the IPC handlers.
  get client(): SeederClient | null {
    return this.seeder && this.seeder.running ? this.seeder.client : null;
  }

  get running(): boolean {
    return this.seeder !== null && this.seeder.running;
  }

  // Whether the seeder is off completely, by the environment or by the person's choice.
  get disabled(): boolean {
    return this.forcedOff || this.settings.disabled;
  }

  // Changes are applied one at a time, so a quick second change cannot start a second program on the same port.
  private serialise<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  start(): Promise<void> {
    return this.serialise(async () => this.launch());
  }

  stop(): Promise<void> {
    return this.serialise(async () => this.halt());
  }

  // Throws a message fit to show when the settings are not valid. Saves, then restarts the seeder with them.
  update(patch: unknown): Promise<SeederSettings> {
    return this.serialise(async () => {
      const problem = validateSettings(patch);
      if (problem) throw new Error(problem);
      const next = sanitizeSettings(patch, this.settings);
      const changed =
        next.enabled !== this.settings.enabled ||
        next.maxBytes !== this.settings.maxBytes ||
        next.disabled !== this.settings.disabled;
      this.settings = next;
      saveSettings(this.settingsFile, next);
      if (changed) {
        await this.halt();
        this.launch();
      }
      return next;
    });
  }

  private launch() {
    if (this.seeder) return;
    if (this.disabled) {
      this.log(this.forcedOff ? "Seeder: turned off by LBRY_NO_SEEDER" : "Seeder: turned off in the settings");
      return;
    }
    try {
      const seeder = this.create(this.settings);
      this.seeder = seeder.start() ? seeder : null;
    } catch (error) {
      this.log(`Seeder: could not start: ${(error as Error).message}`);
      this.seeder = null;
    }
  }

  private async halt() {
    const seeder = this.seeder;
    this.seeder = null;
    if (seeder) await seeder.stop();
  }
}
