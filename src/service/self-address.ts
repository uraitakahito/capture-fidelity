/**
 * Chromium から見た、このサービスの住所を選ぶ。
 *
 * 外へ出られない形の確かめは、「再生用の待ち受けのほかに、このサービスの待ち受けへ届かない」事を、
 * 確かめ用の待ち受け (HTTP と UDP) を置いて見る。確かめ用の待ち受けは、Chromium が network の上で
 * 届きうる住所に置かないと、旗や policy が欠けていても、届かないように見えてしまう。
 *
 * - サービスが host で動く時: 再生用の待ち受けの住所 (`--replay` の host) が、そのまま自分の住所。
 * - サービスが container で動き、再生用の待ち受けを network の gateway に出している時: `--replay` の
 *   host は gateway で、自分の住所ではない。同じ network (同じ subnet) に在る、自分の口の住所を選ぶ。
 */

export interface InterfaceAddress {
  address: string;
  netmask: string;
  family: string;
  internal: boolean;
}

const toNumber = (ipv4: string): number | undefined => {
  const parts = ipv4.split(".");
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return undefined;
    value = value * 256 + Number(part);
  }
  return value;
};

/**
 * `replayHost` (Chromium から見た、再生用の待ち受けの host) と同じ subnet に在る、自分の口の IPv4 の住所。
 * 無ければ `replayHost` をそのまま返す (名で書かれた時・loopback の時も)。
 */
export const pickSelfAddress = (
  replayHost: string,
  interfaces: readonly InterfaceAddress[],
): string => {
  const target = toNumber(replayHost);
  if (target === undefined) return replayHost;
  for (const item of interfaces) {
    if (item.family !== "IPv4" || item.internal) continue;
    const address = toNumber(item.address);
    const mask = toNumber(item.netmask);
    if (address === undefined || mask === undefined) continue;
    // 32 bit の and は符号つきになるので、割り算で上の桁を比べる
    const size = 2 ** 32 - mask;
    if (size > 0 && Math.floor(address / size) === Math.floor(target / size)) return item.address;
  }
  return replayHost;
};
