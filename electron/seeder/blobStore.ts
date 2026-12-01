// TEMPORARY: replaced by the daemon's blob store (bitcoinbrisbane/lbry-desktop#804). Delete with electron/seeder.
import { createHash, randomBytes } from "crypto";
import fs from "fs";
import path from "path";

export const MAX_BLOB_SIZE = 2 * 1024 * 1024; // 2 MiB
export const BLOB_HASH_LENGTH = 96; // SHA-384 as hex

// Only 96 lower case hex characters. The hash becomes a file name and peers choose it, so nothing else may through.
export function validBlobHash(hash: unknown): hash is string {
  return typeof hash === "string" && /^[0-9a-f]{96}$/.test(hash);
}

export function sha384Hex(data: Uint8Array): string {
  return createHash("sha384").update(data).digest("hex");
}

type Entry = { size: number; lastUsed: number };

// Blobs as files named by their hash, the layout lbrynet uses, so the blobs of an existing install are found.
export class BlobStore {
  private index = new Map<string, Entry>();
  private totalSize = 0;
  // Every change to the files and the index runs one after the other, so an eviction never races a read.
  private queue: Promise<unknown> = Promise.resolve();

  // maximumBytes of 0 means no limit. The constructor does not touch the disk, load() does.
  constructor(private readonly directory: string, private readonly maximumBytes = 0) {}

  private exclusive<T>(job: () => Promise<T>): Promise<T> {
    const result = this.queue.then(job, job);
    this.queue = result.catch(() => undefined);
    return result;
  }

  // Creates the directory and indexes the blobs in it. Files that are not blobs (other names, temporary files) are
  // left alone.
  load(): Promise<void> {
    return this.exclusive(async () => {
      await fs.promises.mkdir(this.directory, { recursive: true, mode: 0o700 });
      this.index = new Map();
      this.totalSize = 0;
      for (const name of await fs.promises.readdir(this.directory)) {
        if (!validBlobHash(name)) continue;
        try {
          const info = await fs.promises.stat(path.join(this.directory, name));
          if (!info.isFile()) continue;
          this.index.set(name, { size: info.size, lastUsed: info.mtimeMs });
          this.totalSize += info.size;
        } catch {
          // Gone since the listing.
        }
      }
    });
  }

  get count(): number {
    return this.index.size;
  }

  get size(): number {
    return this.totalSize;
  }

  has(hash: string): boolean {
    return this.index.has(hash);
  }

  // The hashes of every blob held, for announcing them.
  hashes(): string[] {
    return Array.from(this.index.keys());
  }

  // The blob from the disk only. Serving a peer uses this, so a request for a blob we do not hold never makes us
  // download it.
  get(hash: string): Promise<Buffer | undefined> {
    if (!validBlobHash(hash)) return Promise.resolve(undefined);
    return this.exclusive(async () => {
      const entry = this.index.get(hash);
      if (!entry) return undefined;
      try {
        const data = await fs.promises.readFile(path.join(this.directory, hash));
        entry.lastUsed = Date.now();
        return data;
      } catch {
        // The file went away behind our back.
        this.totalSize -= entry.size;
        this.index.delete(hash);
        return undefined;
      }
    });
  }

  // Keeps a blob after checking its bytes match the hash. Written to a temporary name first, so a crash never leaves
  // half a blob.
  set(hash: string, data: Uint8Array): Promise<void> {
    if (!validBlobHash(hash)) return Promise.reject(new Error("blob: invalid hash"));
    if (data.length === 0 || data.length > MAX_BLOB_SIZE) {
      return Promise.reject(new Error(`blob: invalid size ${data.length}`));
    }
    if (sha384Hex(data) !== hash) {
      return Promise.reject(new Error(`blob: data does not match hash ${hash.slice(0, 12)}`));
    }
    return this.exclusive(async () => {
      const existing = this.index.get(hash);
      if (existing) {
        existing.lastUsed = Date.now();
        return;
      }
      const temporary = path.join(this.directory, `.blob-${randomBytes(6).toString("hex")}`);
      try {
        await fs.promises.writeFile(temporary, data, { mode: 0o600 });
        await fs.promises.rename(temporary, path.join(this.directory, hash));
      } catch (error) {
        await fs.promises.rm(temporary, { force: true });
        throw error;
      }
      this.index.set(hash, { size: data.length, lastUsed: Date.now() });
      this.totalSize += data.length;
      await this.evict(hash);
    });
  }

  // Evicts the least recently used blobs until the limit is met.
  clean(): Promise<void> {
    return this.exclusive(() => this.evict(""));
  }

  // The blob named by keep is never removed. Callers hold the queue.
  private async evict(keep: string): Promise<void> {
    if (this.maximumBytes <= 0) return;
    while (this.totalSize > this.maximumBytes) {
      let oldest = "";
      for (const [hash, entry] of this.index) {
        if (hash === keep) continue;
        if (oldest === "" || entry.lastUsed < (this.index.get(oldest) as Entry).lastUsed) oldest = hash;
      }
      if (oldest === "") return;
      await fs.promises.rm(path.join(this.directory, oldest), { force: true });
      this.totalSize -= (this.index.get(oldest) as Entry).size;
      this.index.delete(oldest);
    }
  }
}
