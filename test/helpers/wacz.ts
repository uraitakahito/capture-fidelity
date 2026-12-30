/**
 * 試験で使う、作り物の WACZ。BrowserHive の WACZ と同じ並び (WARC はレコード 1 つを gzip の member 1 つ・
 * 索引は `<鍵> <14 桁> <JSON>`・`datapackage.json` に `browserhive:capture`) を、手元で組む。
 */
import { gzipSync } from "node:zlib";
import { zipSync } from "fflate";

export const PAGE_URL = "http://fixtures.test:8080/plain-html";
export const PAGE_DATE = "2026-12-26T18:35:33.655Z";
export const SHOT_DATE = "2026-12-26T18:35:36.055Z";
export const SHOT_URL = `urn:browserhive:screenshot:after-load:${PAGE_URL}`;
export const SHOT_RECORD = "urn:uuid:7684b707-c037-409c-aa35-f3d1192abd0e";
export const WARC_NAME = "data-000.browserhive.warc.gz";

/** WebP の入れ物の頭だけを持つ、作り物の絵 (画素は無い)。 */
export const fakeWebp = (size = 64): Uint8Array => {
  const bytes = Buffer.alloc(size, 7);
  bytes.write("RIFF", 0, "latin1");
  bytes.writeUInt32LE(size - 8, 4);
  bytes.write("WEBP", 8, "latin1");
  return new Uint8Array(bytes);
};

export interface RecordSpec {
  type: string;
  targetUri: string;
  recordId: string;
  contentType: string;
  body: Uint8Array;
  /** 索引の行の時刻 (ISO)。 */
  date: string;
  /** 記録した HTTP の状態。索引の行に書く (絵のレコードには無い)。 */
  status?: string;
}

/** レコード 1 つの字 (見出し＋本体＋終わりの空行 2 つ)。 */
export const warcRecord = (spec: RecordSpec): Uint8Array =>
  Buffer.concat([
    Buffer.from(
      [
        "WARC/1.1",
        `WARC-Type: ${spec.type}`,
        `WARC-Record-ID: <${spec.recordId}>`,
        `WARC-Target-URI: ${spec.targetUri}`,
        `WARC-Date: ${spec.date}`,
        `Content-Type: ${spec.contentType}`,
        `Content-Length: ${String(spec.body.length)}`,
        "",
        "",
      ].join("\r\n"),
    ),
    spec.body,
    Buffer.from("\r\n\r\n"),
  ]);

const timestamp = (iso: string): string => iso.replace(/[-:TZ]/g, "").slice(0, 14);

export const shotRecord = (body: Uint8Array = fakeWebp()): RecordSpec => ({
  type: "resource",
  targetUri: SHOT_URL,
  recordId: SHOT_RECORD,
  contentType: "image/webp",
  body,
  date: SHOT_DATE,
});

export const pageRecord = (): RecordSpec => ({
  type: "response",
  targetUri: PAGE_URL,
  recordId: "urn:uuid:00000000-0000-4000-8000-000000000001",
  contentType: "application/http; msgtype=response",
  body: Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n<p>ok</p>"),
  date: PAGE_DATE,
  status: "200",
});

/** `browserhive:capture` の、要る欄が揃った形。 */
export const capture = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  build: { version: "35.7.0", revision: "0000000" },
  browser: { product: "Chrome/156.0.8078.79" },
  settings: { viewport: { width: 1280, height: 800 }, devicePixelRatios: [1] },
  settle: {
    strategy: "fully-loaded",
    endedBy: "quiet",
    waitedMs: 2115,
    limits: { minMs: 1000, maxMs: 3000, quietMs: 1000, networkConcurrency: 0 },
  },
  screenshots: [
    { stage: "after-load", url: SHOT_URL, date: SHOT_DATE, record: SHOT_RECORD, bytes: 64 },
  ],
  ...overrides,
});

/** `browserhive:capture` から、欄を 1 つ抜いた形。 */
export const captureWithout = (key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(capture()).filter(([name]) => name !== key));

export const datapackage = (
  // 欄を入れない時は null (undefined を渡すと、既定の capture() が入ってしまう)
  captureFields: Record<string, unknown> | null = capture(),
  overrides: Record<string, unknown> = {},
): string =>
  JSON.stringify({
    profile: "data-package",
    wacz_version: "1.1.1",
    mainPageURL: PAGE_URL,
    mainPageDate: PAGE_DATE,
    ...(captureFields === null ? {} : { "browserhive:capture": captureFields }),
    ...overrides,
  });

export interface WaczSpec {
  records?: RecordSpec[];
  datapackage?: string | undefined;
  /** 索引の字を、組んだ物の代わりに置く。 */
  index?: string | undefined;
  /** 索引の行を、書く前に替える (位置をずらす など)。 */
  alterLine?: (fields: Record<string, string>, record: RecordSpec) => Record<string, string>;
  /** 索引の行の頭に書く名を替える (既定は、レコードの名)。 */
  indexKey?: (record: RecordSpec) => string;
  /** WARC の file を WACZ に入れない (索引は、在る事にして書く)。 */
  omitWarc?: boolean;
}

/** 作り物の WACZ を組む。既定は、ページの応答 1 つと、読み込みの後の絵 1 枚。 */
export const makeWacz = (spec: WaczSpec = {}): Uint8Array => {
  const records = spec.records ?? [pageRecord(), shotRecord()];
  const members: Buffer[] = [];
  const lines: string[] = [];
  let offset = 0;
  for (const record of records) {
    const member = gzipSync(warcRecord(record));
    const fields: Record<string, string> = {
      url: record.targetUri,
      mime: record.contentType,
      ...(record.status === undefined ? {} : { status: record.status }),
      length: String(member.length),
      offset: String(offset),
      filename: WARC_NAME,
    };
    const written = spec.alterLine?.(fields, record) ?? fields;
    const key = spec.indexKey?.(record) ?? record.targetUri;
    lines.push(`${key} ${timestamp(record.date)} ${JSON.stringify(written)}`);
    members.push(member);
    offset += member.length;
  }
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  if (spec.omitWarc !== true) {
    // WARC は、BrowserHive と同じく無圧縮 (stored) で入れる
    files[`archive/${WARC_NAME}`] = [new Uint8Array(Buffer.concat(members)), { level: 0 }];
  }
  const index = "index" in spec ? spec.index : `${lines.join("\n")}\n`;
  if (index !== undefined) files["indexes/index.cdxj"] = Buffer.from(index);
  const data = "datapackage" in spec ? spec.datapackage : datapackage();
  if (data !== undefined) files["datapackage.json"] = Buffer.from(data);
  return zipSync(files);
};
