// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814 and #876.
import http from "http";
import { SeederError } from "./client";

const SD_HASH = /^[0-9a-f]{96}$/;

type OxideJob = { hash?: string; state?: string; running?: boolean; have?: number; total?: number };
type OxideStream = { sd?: string; size?: number; have?: number; total?: number; complete?: boolean };

const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

// LBRY Oxide reports a download's state in German. "fertig" is finished; anything else that is not a failure is
// still under way or waiting its turn.
export function pinJobFromOxide(job: OxideJob) {
  const have = number(job.have);
  const total = number(job.total);
  const text = String(job.state || "");
  let state: "running" | "done" | "failed" = "running";
  if (text === "fertig" || (total > 0 && have >= total)) state = "done";
  else if (/fehl/i.test(text)) state = "failed";
  return {
    sd_hash: String(job.hash || ""),
    state,
    total,
    have,
    failed: 0,
    bytes: 0,
    ...(state === "failed" ? { error: text } : {}),
  };
}

// Answers the seeder's method names from LBRY Oxide's local API, so the rest of the app does not care which program
// is seeding. Only the main process calls it: the access key never reaches the renderer.
export class OxideClient {
  constructor(
    private readonly port: number,
    private readonly token: string,
    private readonly timeoutMs = 10_000
  ) {}

  private request(method: "GET" | "POST", path: string): Promise<any> {
    const origin = `http://127.0.0.1:${this.port}`;
    return new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: "127.0.0.1",
          port: this.port,
          method,
          path,
          timeout: this.timeoutMs,
          // Oxide only takes a change from its own pages, which it tells by the Origin.
          headers: { Authorization: `Bearer ${this.token}`, Origin: origin, "Content-Length": 0 },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () => {
            if (response.statusCode === 401) return reject(new SeederError("LBRY Oxide refused the access key"));
            if (response.statusCode !== 200)
              return reject(new SeederError(`LBRY Oxide answered ${response.statusCode}`));
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
              reject(new SeederError("LBRY Oxide sent an answer that is not JSON"));
            }
          });
        }
      );
      request.on("timeout", () => request.destroy(new SeederError("LBRY Oxide did not answer in time")));
      request.on("error", (error) =>
        reject(error instanceof SeederError ? error : new SeederError(`Cannot reach LBRY Oxide: ${error.message}`))
      );
      request.end();
    });
  }

  private sdHash(params: Record<string, unknown>): string {
    const hash = String(params.sd_hash || "").toLowerCase();
    if (!SD_HASH.test(hash)) throw new SeederError("That is not a stream hash");
    return hash;
  }

  private async streams(): Promise<OxideStream[]> {
    const list = await this.request("GET", "/api/streams");
    return Array.isArray(list) ? list : [];
  }

  async call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    switch (method) {
      case "status":
        return this.status();
      case "peers":
        return this.peers();
      case "blob_pin": {
        const hash = this.sdHash(params);
        const reply = await this.request("POST", `/api/get/${hash}`);
        if (reply && reply.ok === false)
          throw new SeederError(String(reply.error || "LBRY Oxide refused the download"));
        const jobs = (await this.call("blob_pin_list")) as Array<ReturnType<typeof pinJobFromOxide>>;
        return jobs.find((job) => job.sd_hash === hash) || pinJobFromOxide({ hash, state: "", running: true });
      }
      case "blob_pin_list": {
        const status = await this.request("GET", "/api/status");
        return (Array.isArray(status.jobs) ? status.jobs : []).map(pinJobFromOxide);
      }
      case "blob_pinned":
        return (await this.streams())
          .filter((stream) => stream.complete && typeof stream.sd === "string")
          .map((stream) => ({ sd_hash: stream.sd, blobs: number(stream.total), bytes: number(stream.size) }));
      case "blob_unpin": {
        const hash = this.sdHash(params);
        const reply = await this.request("POST", `/api/streams/del/${hash}`);
        if (reply && reply.ok === false)
          throw new SeederError(String(reply.error || "LBRY Oxide refused to remove it"));
        return hash;
      }
      default:
        throw new SeederError("LBRY Oxide does not do that");
    }
  }

  private async status() {
    const [status, streams] = await Promise.all([this.request("GET", "/api/status"), this.streams()]);
    const way = status.way || {};
    const kept = streams.filter((stream) => stream.complete);
    return {
      blobs: number(status.blobs),
      size_bytes: number(status.used_bytes),
      limit_bytes: number(status.limit_bytes),
      pinned: kept.length,
      pinned_bytes: kept.reduce((sum, stream) => sum + number(stream.size), 0),
      serving: {
        listening: true,
        port: number(status.tcp_port),
        served: number(status.traffic && status.traffic.blobs),
      },
      dht: {
        listening: !!status.dht_running,
        connected: number(status.dht_contacts) > 0,
        nodes: number(status.dht_contacts),
        announced: number(status.announce && status.announce.ok_total),
      },
      // How it is sharing, in Oxide's own words: role "seed", giving "bridge", "mesh" or "direct...", reach "yes",
      // "no" or "unknown".
      oxide: {
        role: String(way.role || ""),
        giving: String(way.giving || ""),
        reach: String(way.reach || ""),
        served_bytes: number(status.traffic && status.traffic.bytes),
      },
    };
  }

  private async peers() {
    const status = await this.request("GET", "/api/status");
    const list = status.traffic && Array.isArray(status.traffic.peer_list) ? status.traffic.peer_list : [];
    // Oxide's list of who fetched is passed on only as far as its shape is known: an address each.
    const clients = list
      .map((peer: any) =>
        typeof peer === "string" ? { address: peer } : peer && typeof peer === "object" ? peer : null
      )
      .filter((peer: any) => peer && typeof (peer.address ?? peer.ip ?? peer.addr) === "string")
      .map((peer: any) => ({
        address: String(peer.address ?? peer.ip ?? peer.addr),
        connections: number(peer.connections ?? peer.sessions),
        blobs: number(peer.blobs),
        bytes: number(peer.bytes),
        first_seen: "",
        last_seen: "",
      }));
    return { nodes: [], clients };
  }
}
