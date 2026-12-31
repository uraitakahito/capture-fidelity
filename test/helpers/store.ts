/**
 * 試験の代役: 保管庫 (S3) の、署名つきの URL の答え方だけを真似る待ち受け。
 *
 *   /objects/<名>?expires=<ms の時刻>   期限の内なら 200 で中身、過ぎていれば 403 (S3 と同じ)
 *   /redirect                           302 (別の宛先へ)
 *   /stream?bytes=<数>                  長さを名乗らずに、その数の byte を流す
 *   /hang                               見出しだけ返して、本文を流さない
 *   ほか                                404
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface Store {
  origin: string;
  /** 期限つきの URL を出す (既定は 5 分)。 */
  urlFor: (name: string, ttlMs?: number) => string;
  /** 届いた要求の path。 */
  requests: string[];
  close: () => Promise<void>;
}

export const startStore = async (objects: Record<string, Uint8Array>): Promise<Store> => {
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://store.invalid");
    requests.push(url.pathname);
    if (url.pathname === "/redirect") {
      res.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" });
      res.end();
      return;
    }
    if (url.pathname === "/stream") {
      const total = Number(url.searchParams.get("bytes"));
      res.writeHead(200, { "content-type": "application/octet-stream" });
      const chunk = Buffer.alloc(64 * 1024);
      let sent = 0;
      const pump = (): void => {
        while (sent < total) {
          sent += chunk.length;
          if (!res.write(chunk)) {
            res.once("drain", pump);
            return;
          }
        }
        res.end();
      };
      pump();
      return;
    }
    if (url.pathname === "/hang") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.flushHeaders();
      return;
    }
    const name = /^\/objects\/(.+)$/.exec(url.pathname)?.[1];
    const body = name === undefined ? undefined : objects[name];
    if (body === undefined) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (Date.now() > Number(url.searchParams.get("expires"))) {
      res.writeHead(403, { "content-type": "application/xml" });
      res.end("<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>");
      return;
    }
    res.writeHead(200, { "content-type": "application/wacz", "content-length": body.length });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return {
    origin,
    urlFor: (name, ttlMs = 300_000) =>
      `${origin}/objects/${name}?expires=${String(Date.now() + ttlMs)}&signature=secret-signature`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
};
