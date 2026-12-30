/**
 * 再生に使う Chromium を、再生用の待ち受けのほかに届かなくする起動の旗。
 *
 * 再生するページは、よそで書かれた JS を動かす。service worker が記録から答えるのは、ページが
 * 普通に出す要求だけで、WebSocket・sandbox の iframe・worker・WebRTC などは service worker を
 * 通らずに外へ出ようとする。それを止めるのは、ビューアではなく、この旗と network の側。
 *
 * - `--proxy-server` を、誰も待ち受けていない所 (container の中の loopback の 9 番) に向ける。
 *   proxy を通る要求は、みな `ERR_PROXY_CONNECTION_FAILED` で終わる。名前も引きに行かない。
 * - `--proxy-bypass-list` で、再生用の待ち受け 1 つだけを proxy の外に置く。`<-loopback>` は、
 *   loopback を暗黙に proxy の外に置く決まりを外す (container の中の CDP の待ち受けに、
 *   ページから届かせない)。
 * - QUIC は使わせない (UDP で proxy を通らない)。
 * - WebRTC は、proxy を通らない UDP を使わせない。**これは起動の旗では効かない** (Chrome 156 で、旗を
 *   付けても STUN の UDP が出た)。効くのは、管理の policy (`MANAGED_POLICY`) の file。旗も付けておく。
 * - 再生用の待ち受けは http。service worker は安全な origin でしか動かないので、その origin だけを
 *   安全として扱わせる。
 *
 * まだ確かめていない道: 名前を引く問い合わせ (DNS)。proxy を通る要求は名前を引かないが、Chromium が
 * 自分で名前を引く所 (先引き・WebRTC の候補集めなど) が残っていないか、network の resolver が外へ
 * 回さないかは、本物の Chromium に当てる試験で見る。`--dns-prefetch-disable` が効くかも、そこで見る。
 *
 * 外へ出られない形は、3 つで出来ている: この旗・管理の policy の file・外へ出られない network
 * (host だけに届く)。旗と policy が効いているかは、再生の前に確かめる (replayer.ts の assertIsolated)。
 */

/** Chromium から見た、再生用の待ち受けの住所。 */
export interface ReplayAddress {
  /** IPv4 の住所か host の名。 */
  host: string;
  port: number;
}

/**
 * Chromium の管理の policy。JSON にして、Chromium が policy を読む folder に置く
 * (Debian の chromium は `/etc/chromium/policies/managed/`、Google Chrome は
 * `/etc/opt/chrome/policies/managed/`)。
 */
export const MANAGED_POLICY = { WebRtcIPHandling: "disable_non_proxied_udp" } as const;

/** 誰も待ち受けていない proxy。container の中の loopback の discard の番号。 */
export const DEAD_PROXY = "http://127.0.0.1:9";

const HOST = /^[A-Za-z0-9.-]+$/;

/** 住所を `host:port` の字にする。旗に書けない字 (空白・`;`・`*` など) を含む host は断る。 */
export const hostPort = (address: ReplayAddress): string => {
  if (!HOST.test(address.host)) {
    throw new RangeError(`再生用の待ち受けの host が、IPv4 の住所か名でない: ${address.host}`);
  }
  if (!Number.isInteger(address.port) || address.port < 1 || address.port > 65535) {
    throw new RangeError(
      `再生用の待ち受けの port が、1〜65535 の整数でない: ${String(address.port)}`,
    );
  }
  return `${address.host}:${String(address.port)}`;
};

/** Chromium から見た、再生用の待ち受けの origin (`http://host:port`)。 */
export const replayOrigin = (address: ReplayAddress): string => `http://${hostPort(address)}`;

/** 起動の旗の並び。どれも空白を含まない (環境変数 1 つに、空白で区切って渡せる)。 */
export const isolationArgs = (address: ReplayAddress): string[] => [
  `--proxy-server=${DEAD_PROXY}`,
  `--proxy-bypass-list=<-loopback>;${hostPort(address)}`,
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-quic",
  "--dns-prefetch-disable",
  `--unsafely-treat-insecure-origin-as-secure=${replayOrigin(address)}`,
];
