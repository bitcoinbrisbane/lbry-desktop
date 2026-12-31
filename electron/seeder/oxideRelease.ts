// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814 and #876.
// LBRY Oxide (github.com/donpacko-source/lbry-oxide, MIT) is another author's node. The app does not ship it: when
// the person picks it as their seeding program, this downloads one fixed release, and runs it only if the download
// has the checksum written below. A newer release is taken by changing this file, never by asking the network.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";

export const OXIDE_VERSION = "0.8.2";
export const OXIDE_RELEASE_URL = `https://github.com/donpacko-source/lbry-oxide/releases/download/v${OXIDE_VERSION}/`;

export type OxideAsset = { file: string; sha256: string; size: number; program: string };

// By `${platform}-${arch}` as Node names them. macOS is published only as a disk image, which is not handled here.
export const OXIDE_ASSETS: Record<string, OxideAsset> = {
  "linux-x64": {
    file: "lbry-oxide-linux-x86_64.tar.gz",
    sha256: "40d0277acbdb532e9cebc97fcc72e469337a577fb5b8a506858a1af01c46e01b",
    size: 16576985,
    program: "lbry-oxide",
  },
  "linux-arm64": {
    file: "lbry-oxide-linux-arm64.tar.gz",
    sha256: "976998155cd67e91fc008ade862eae0e026ee22016406faa53e48c065066ba85",
    size: 15825063,
    program: "lbry-oxide",
  },
  "win32-x64": {
    file: "lbry-oxide-windows-x86_64.zip",
    sha256: "ec8f9f01645d84c6ed08b01b373739f69cfbca937dcb5f60e7694cfe0f269d8e",
    size: 15305011,
    program: "lbry-oxide.exe",
  },
};

export class OxideUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OxideUnavailableError";
  }
}

export function oxideAssetFor(platform: string, arch: string): OxideAsset | null {
  return OXIDE_ASSETS[`${platform}-${arch}`] || null;
}

// The one file wanted from a .tar: the program, which sits one folder down. Nothing else is written to disk.
export function programFromTar(tar: Buffer, program: string): Buffer | null {
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const text = (from: number, length: number) => {
      const field = header.subarray(from, from + length);
      const end = field.indexOf(0);
      return field.subarray(0, end === -1 ? length : end).toString("utf8");
    };
    const size = parseInt(text(124, 12).trim() || "0", 8);
    if (!Number.isSafeInteger(size) || size < 0) return null;
    const type = text(156, 1);
    const prefix = text(345, 155);
    const name = prefix ? `${prefix}/${text(0, 100)}` : text(0, 100);
    const start = offset + 512;
    if ((type === "0" || type === "") && isProgramPath(name, program)) {
      return start + size <= tar.length ? Buffer.from(tar.subarray(start, start + size)) : null;
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  return null;
}

function isProgramPath(name: string, program: string): boolean {
  const parts = name.split("/").filter((part) => part !== "" && part !== ".");
  return parts.length === 2 && parts[1] === program;
}

export function programFromZip(zip: Buffer, program: string): Buffer | null {
  // Only needed on Windows, so only loaded there.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const AdmZip = require("adm-zip");
  const entry = new AdmZip(zip)
    .getEntries()
    .find(
      (item: { isDirectory: boolean; entryName: string }) => !item.isDirectory && isProgramPath(item.entryName, program)
    );
  return entry ? entry.getData() : null;
}

export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

export type EnsureOptions = {
  // Where downloaded programs are kept, one folder per version.
  directory: string;
  platform: string;
  arch: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  log?: (message: string) => void;
};

// The path of the program, downloading it first when it is not there yet. Throws a message fit to show.
export async function ensureOxide(options: EnsureOptions): Promise<string> {
  const asset = oxideAssetFor(options.platform, options.arch);
  if (!asset) throw new OxideUnavailableError("LBRY Oxide has no download for this kind of computer.");
  const folder = path.join(options.directory, OXIDE_VERSION);
  const target = path.join(folder, asset.program);
  if (fs.existsSync(target)) return target;

  const log = options.log ?? console.log;
  const fetchFn = options.fetch ?? (fetch as unknown as FetchLike);
  const url = OXIDE_RELEASE_URL + asset.file;
  log(`Seeder: downloading LBRY Oxide ${OXIDE_VERSION} from ${url}`);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? 180_000);
  let archive: Buffer;
  try {
    const response = await fetchFn(url, { signal: abort.signal });
    if (!response.ok) throw new OxideUnavailableError(`The download of LBRY Oxide answered ${response.status}.`);
    archive = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof OxideUnavailableError) throw error;
    throw new OxideUnavailableError(`LBRY Oxide could not be downloaded: ${(error as Error).message}`);
  } finally {
    clearTimeout(timer);
  }

  // Checked before anything is unpacked or written where it could be run.
  const sha256 = crypto.createHash("sha256").update(archive).digest("hex");
  if (archive.length !== asset.size || sha256 !== asset.sha256) {
    throw new OxideUnavailableError("The LBRY Oxide download did not match its checksum, so it was not used.");
  }
  const program = asset.file.endsWith(".zip")
    ? programFromZip(archive, asset.program)
    : programFromTar(zlib.gunzipSync(archive), asset.program);
  if (!program) throw new OxideUnavailableError("The LBRY Oxide download did not contain the program.");

  fs.mkdirSync(folder, { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, program, { mode: 0o755 });
  fs.renameSync(temporary, target);
  return target;
}
