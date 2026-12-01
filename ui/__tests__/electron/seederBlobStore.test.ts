// TEMPORARY: goes with electron/seeder (bitcoinbrisbane/lbry-desktop#814).
import fs from "fs";
import os from "os";
import path from "path";
import { BlobStore, MAX_BLOB_SIZE, sha384Hex, validBlobHash } from "../../../electron/seeder/blobStore";

let root: string;
let directory: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "blobstore-"));
  directory = path.join(root, "blobfiles");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const blob = (text: string, repeat = 1) => Buffer.from(text.repeat(repeat));
const loaded = async (maximumBytes = 0) => {
  const store = new BlobStore(directory, maximumBytes);
  await store.load();
  return store;
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("BlobStore", () => {
  it("returns a blob after a new store is made on the same directory", async () => {
    const data = blob("some blob data");
    await (await loaded()).set(sha384Hex(data), data);

    const again = await loaded();
    expect(await again.get(sha384Hex(data))).toEqual(data);
    expect(again.count).toBe(1);
    expect(again.size).toBe(data.length);
  });

  it("rejects data that does not match the hash and leaves nothing behind", async () => {
    const store = await loaded();
    await expect(store.set(sha384Hex(blob("other")), blob("real"))).rejects.toThrow(/does not match/);
    expect(store.count).toBe(0);
    expect(fs.readdirSync(directory)).toEqual([]);
  });

  it("rejects bad hashes and sizes", async () => {
    const store = await loaded();
    const good = sha384Hex(blob("x"));
    for (const hash of ["", "abc", `../${"a".repeat(93)}`, good.toUpperCase()]) {
      await expect(store.set(hash, blob("x"))).rejects.toThrow(/invalid hash/);
    }
    await expect(store.set(sha384Hex(Buffer.alloc(0)), Buffer.alloc(0))).rejects.toThrow(/invalid size/);
    const big = Buffer.alloc(MAX_BLOB_SIZE + 1);
    await expect(store.set(sha384Hex(big), big)).rejects.toThrow(/invalid size/);
  });

  it("never serves a path or a blob it does not hold", async () => {
    const store = await loaded();
    fs.writeFileSync(path.join(root, "secret"), "secret");
    expect(await store.get("../secret")).toBeUndefined();
    expect(await store.get(sha384Hex(blob("unknown")))).toBeUndefined();
    expect(validBlobHash(undefined)).toBe(false);
  });

  it("evicts the least recently used blob when over the limit", async () => {
    const [a, b, c] = [blob("a", 100), blob("b", 100), blob("c", 100)];
    const store = await loaded(250);
    await store.set(sha384Hex(a), a);
    await wait(5);
    await store.set(sha384Hex(b), b);
    await wait(5);
    await store.get(sha384Hex(a)); // a is now newer than b
    await wait(5);
    await store.set(sha384Hex(c), c);

    expect(store.has(sha384Hex(b))).toBe(false);
    expect(store.has(sha384Hex(a))).toBe(true);
    expect(store.has(sha384Hex(c))).toBe(true);
    expect(store.size).toBe(200);
    expect(fs.existsSync(path.join(directory, sha384Hex(b)))).toBe(false);
  });

  it("never evicts the blob it just wrote", async () => {
    const store = await loaded(10);
    const data = blob("x", 100);
    await store.set(sha384Hex(data), data);
    expect(store.has(sha384Hex(data))).toBe(true);
  });

  it("ignores files that are not blobs when loading", async () => {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, ".blob-123"), "partial");
    fs.writeFileSync(path.join(directory, "notes.txt"), "hi");
    expect((await loaded()).count).toBe(0);
  });

  it("forgets a blob whose file was removed", async () => {
    const store = await loaded();
    const data = blob("data");
    await store.set(sha384Hex(data), data);
    fs.rmSync(path.join(directory, sha384Hex(data)));
    expect(await store.get(sha384Hex(data))).toBeUndefined();
    expect(store.count).toBe(0);
    expect(store.size).toBe(0);
  });

  it("stays under the limit with many writes at once", async () => {
    const store = await loaded(1000);
    await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        const data = Buffer.alloc(100, i);
        await store.set(sha384Hex(data), data);
        await store.get(sha384Hex(data));
        await store.clean();
      })
    );
    expect(store.size).toBeLessThanOrEqual(1000);
    expect(fs.readdirSync(directory).every((name) => validBlobHash(name))).toBe(true);
  });

  it("lists the hashes it holds", async () => {
    const store = await loaded();
    const data = blob("listed");
    await store.set(sha384Hex(data), data);
    expect(store.hashes()).toEqual([sha384Hex(data)]);
  });
});
