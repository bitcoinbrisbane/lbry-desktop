// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
import http from "http";
import { basicAuthHeader, DaemonCredentials } from "../daemonAuth";

export class SeederError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
    this.name = "SeederError";
  }
}

// Calls the seeder's local JSON-RPC server. Only the main process does, so the credentials never reach the renderer.
export class SeederClient {
  constructor(private readonly port: number, private readonly credentials: DaemonCredentials, private readonly timeoutMs = 10_000) {}

  call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    return new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: "127.0.0.1",
          port: this.port,
          method: "POST",
          path: "/",
          timeout: this.timeoutMs,
          headers: {
            "Content-Type": "application/json-rpc",
            "Content-Length": Buffer.byteLength(body),
            Authorization: basicAuthHeader(this.credentials),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () => {
            if (response.statusCode === 401) return reject(new SeederError("The seeder refused the credentials"));
            if (response.statusCode !== 200) return reject(new SeederError(`The seeder answered ${response.statusCode}`));
            try {
              const reply = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              if (reply.error) return reject(new SeederError(String(reply.error.message), reply.error.code));
              resolve(reply.result);
            } catch {
              reject(new SeederError("The seeder sent an answer that is not JSON"));
            }
          });
        }
      );
      request.on("timeout", () => request.destroy(new SeederError("The seeder did not answer in time")));
      request.on("error", (error) => reject(error instanceof SeederError ? error : new SeederError(`Cannot reach the seeder: ${error.message}`)));
      request.end(body);
    });
  }
}
