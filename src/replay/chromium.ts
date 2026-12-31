/**
 * 再生に使う Chromium を、再生用の待ち受けのほかに届かなくする起動の旗。
 *
 * 再生するページは、よそで書かれた JS を動かす。ビューアは、ページの要求の多くを記録から答える。
 * 合成の見本 test/fixtures/pages/egress では、fetch・絵・beacon・WebSocket・worker・sandbox の iframe
 * からの要求は、旗の無い Chromium でも受け側に届かなかった (capture-player v0.14.0 で見た事)。
 * WebRTC の UDP と、名前の問い合わせは、ビューアを抜ける (試験が確かめているのは、この 2 つ)。
 * ビューアが何を捕まえるかには頼らない。止めるのは、この旗と network の側。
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
 * 名前を引く問い合わせ (DNS) も、この形では出ない (本物の Chromium に当てる試験 test/e2e/isolation.e2e.ts が、
 * Chromium の net-log で見る)。旗の無い Chromium は、ページの名前のほかに、自分の用事 (更新の確かめなど) でも
 * resolver に問い合わせる。旗を付けると、どれも proxy に回って、引く仕事そのものが作られない。
 *
 * 外へ出られない形は、4 つで出来ている: この旗・管理の policy の file・外へ出られない network
 * (host だけに届く)・resolver を渡さない事 (network が resolver を持つと、そこが名前を外へ回しうる)。
 * 旗と policy が効いているかは、再生の前に確かめる (replayer.ts の assertIsolated)。network と resolver は、
 * Chromium を起こす側の持ち物で、この部品からは確かめられない。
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

/**
 * Chromium から見た、再生用の待ち受けの origin (`http://host:port`)。URL の決まりで整えた形で返す
 * (大文字の名・80 番・頭に 0 の付く番地も、Chromium が要求の URL に書く形と同じになる。字のまま使うと、
 * 要求がこの待ち受け宛てかを見る所が、黙って合わなくなる)。
 */
export const replayOrigin = (address: ReplayAddress): string =>
  new URL(`http://${hostPort(address)}`).origin;

/** 起動の旗の並び。どれも空白を含まない (環境変数 1 つに、空白で区切って渡せる)。 */
export const isolationArgs = (address: ReplayAddress): string[] => [
  `--proxy-server=${DEAD_PROXY}`,
  `--proxy-bypass-list=<-loopback>;${hostPort(address)}`,
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-quic",
  "--dns-prefetch-disable",
  `--unsafely-treat-insecure-origin-as-secure=${replayOrigin(address)}`,
];
