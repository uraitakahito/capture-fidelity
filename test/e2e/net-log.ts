/**
 * Chromium の net-log (`--log-net-log=<file>`) から、名前を引いた事と、UDP を送った事を読む。
 *
 * proxy を通る要求は、Chromium が名前を引かない。名前を引く・UDP を送る、は、proxy を通らずに外へ
 * 出ようとした印。受け側の待ち受けに届いたかでは見えない物 (resolver への問い合わせ・multicast) を、
 * Chromium の側の記録で見る。
 *
 * 「引いた」と数えるのは、引く仕事が出来た時 (`HOST_RESOLVER_MANAGER_JOB`) と、resolver に問い合わせた時
 * (`DNS_TRANSACTION_QUERY`)。**`HOST_RESOLVER_MANAGER_REQUEST` だけでは数えない**: Chromium は、proxy を
 * 通る要求でも、手元の cache だけを見る問いを出す (仕事を作らずに、すぐ ERR_NAME_NOT_RESOLVED で終わる)。
 * 外へ出られない形の Chromium にも、この問いは在る (Chromium 156 で見た)。
 *
 * file は、Chromium が動いている間は書きかけ (終わりの `]}` が無い)。頭の定数と、1 行 1 件の出来事を
 * 別々に読む。
 */

export interface NetLogFindings {
  /**
   * Chromium が、名前を引く所に問うた host (cache だけを見る問いを含む。引いたとは限らない)。
   * 「log が、その時点まで書かれている・出来事を読めている」の印に使う。
   */
  asked: string[];
  /** Chromium が引こうとした名前 (scheme・port・終わりの点を除いた host)。 */
  resolved: string[];
  /** UDP を送った宛先 (`address:port`)。 */
  udpSent: string[];
  /** TCP で繋ごうとした宛先 (`address:port`)。繋がったとは限らない。名前で開いたなら、引けた番地が載る。 */
  tcpTried: string[];
}

interface NetLogEvent {
  type: number;
  params?: Record<string, unknown>;
}

const EVENTS_MARK = '"events": [';

/** 名前を引く所への問い。cache だけを見る問いも、これで載る。params に host が載る。 */
const RESOLVE_REQUEST = "HOST_RESOLVER_MANAGER_REQUEST";
/** 名前を引く仕事。params に host (`scheme://host:port` の字か、{ host, port } の組) が載る。 */
const RESOLVE_JOB = "HOST_RESOLVER_MANAGER_JOB";
/** resolver への問い合わせ。params の qname に、名前が載る。 */
const DNS_QUERY = "DNS_TRANSACTION_QUERY";
const UDP_SENT = "UDP_BYTES_SENT";
const UDP_CONNECT = "UDP_CONNECT";
const TCP_ATTEMPT = "TCP_CONNECT_ATTEMPT";

/** `scheme://host:port`・`host:port`・`host.` から、host だけを取る。 */
const bareHost = (text: string): string =>
  text
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");

const hostOf = (params: Record<string, unknown>): string | undefined => {
  const host = params["host"];
  if (typeof host === "string") return bareHost(host);
  if (typeof host === "object" && host !== null && "host" in host) {
    const inner: unknown = host.host;
    return typeof inner === "string" ? bareHost(inner) : undefined;
  }
  return undefined;
};

export const readNetLog = (text: string): NetLogFindings => {
  const mark = text.indexOf(EVENTS_MARK);
  if (mark < 0) throw new Error("net-log の頭 (定数) を読めない");
  // 頭は `{"constants": {…},` まで。閉じて、JSON として読む
  const head = text.slice(0, mark).trimEnd().replace(/,$/, "");
  const constants = (
    JSON.parse(`${head}}`) as { constants: { logEventTypes: Record<string, number> } }
  ).constants;
  // 出来事の名が、この Chromium の定数に無ければ断る (名が替わった log を「何も無かった」と読まない)
  const typeOf = (name: string): number => {
    const type = constants.logEventTypes[name];
    if (type === undefined) throw new Error(`net-log の定数に、出来事の名が無い: ${name}`);
    return type;
  };
  const resolveRequest = typeOf(RESOLVE_REQUEST);
  const resolveJob = typeOf(RESOLVE_JOB);
  const dnsQuery = typeOf(DNS_QUERY);
  const udpSent = typeOf(UDP_SENT);
  const udpConnect = typeOf(UDP_CONNECT);
  const tcpAttempt = typeOf(TCP_ATTEMPT);

  const asked = new Set<string>();
  const resolved = new Set<string>();
  const sent = new Set<string>();
  const tried = new Set<string>();
  /** socket (source の id) → 繋いだ宛先。送った宛先が出来事に載らない時に使う。 */
  const connected = new Map<number, string>();
  for (const line of text.slice(mark + EVENTS_MARK.length).split("\n")) {
    const trimmed = line.trim().replace(/,$/, "");
    if (!trimmed.startsWith("{")) continue;
    let event: NetLogEvent & { source?: { id?: number } };
    try {
      event = JSON.parse(trimmed) as NetLogEvent & { source?: { id?: number } };
    } catch {
      // 書きかけの終わりの行
      continue;
    }
    const params = event.params ?? {};
    if (event.type === resolveRequest || event.type === resolveJob) {
      const host = hostOf(params);
      if (host !== undefined) (event.type === resolveJob ? resolved : asked).add(host);
    }
    const qname = params["qname"];
    if (event.type === dnsQuery && typeof qname === "string") resolved.add(bareHost(qname));
    const address = params["address"];
    if (event.type === tcpAttempt && typeof address === "string") tried.add(address);
    if (
      event.type === udpConnect &&
      typeof address === "string" &&
      event.source?.id !== undefined
    ) {
      connected.set(event.source.id, address);
    }
    if (event.type === udpSent) {
      const to =
        typeof address === "string"
          ? address
          : event.source?.id === undefined
            ? undefined
            : connected.get(event.source.id);
      sent.add(to ?? "unknown");
    }
  }
  return {
    asked: [...asked].sort(),
    resolved: [...resolved].sort(),
    udpSent: [...sent].sort(),
    tcpTried: [...tried].sort(),
  };
};
