/**
 * WACZ の索引 (`indexes/index.cdxj`) を読む。
 *
 * 1 行が、記録 1 つ: `<並べる鍵> <14 桁の時刻> <JSON>`。JSON の `filename`・`offset`・`length` が、
 * WARC のどの file の、どこから何 byte がそのレコード (gzip の member 1 つ) かを言う。
 */

/** 索引の行として読めない。 */
export class CdxjError extends Error {
  override name = "CdxjError";
}

export interface CdxjEntry {
  /** 記録の URL (`urn:browserhive:screenshot:…` のような、http でない名も在る)。 */
  url: string;
  /** 14 桁の時刻 (UTC。`20261226183533`)。 */
  timestamp: string;
  /** 記録した HTTP の状態 (`200`)。絵や写しのレコードには無い。 */
  status: string | undefined;
  mime: string | undefined;
  /** WARC の file の名 (`archive/` からの名)。 */
  filename: string;
  offset: number;
  length: number;
}

const LINE = /^(\S+) (\d{14}) (\{.*\})$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const optionalText = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** 索引は数を字で書く (`"offset":"416"`)。数でも字でも受け、0 以上の整数でなければ undefined。 */
const count = (value: unknown): number | undefined => {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
  return /^\d+$/.test(text) ? Number(text) : undefined;
};

/** 索引の字を、行ごとに読む。空の行は飛ばす。形の違う行が 1 つでも在れば、何行目かを言って止まる。 */
export const parseCdxj = (text: string): CdxjEntry[] => {
  const entries: CdxjEntry[] = [];
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    const where = `索引の ${String(index + 1)} 行目`;
    const match = LINE.exec(line);
    if (match === null) throw new CdxjError(`${where}の形が違う`);
    const [, , timestamp = "", json = ""] = match;
    let fields: unknown;
    try {
      fields = JSON.parse(json);
    } catch {
      throw new CdxjError(`${where}の JSON が読めない`);
    }
    if (!isRecord(fields)) throw new CdxjError(`${where}の JSON が object でない`);
    const url = optionalText(fields["url"]);
    const filename = optionalText(fields["filename"]);
    const offset = count(fields["offset"]);
    const length = count(fields["length"]);
    if (
      url === undefined ||
      filename === undefined ||
      offset === undefined ||
      length === undefined
    ) {
      throw new CdxjError(`${where}に url・filename・offset・length のどれかが無い`);
    }
    entries.push({
      url,
      timestamp,
      status: optionalText(fields["status"]),
      mime: optionalText(fields["mime"]),
      filename,
      offset,
      length,
    });
  }
  return entries;
};

/** ISO の時刻 (`2026-12-26T18:35:36.055Z`) を、索引の 14 桁 (`20261226183536`) にする。 */
export const timestampOf = (iso: string): string | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/.exec(iso);
  return match === null ? undefined : match.slice(1).join("");
};
