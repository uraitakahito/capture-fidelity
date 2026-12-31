/**
 * e2e の試験の台: 外へ出られない network と、その上の使い捨ての Chromium を起こして、終わりに消す。
 *
 * 起こす Chromium は 5 つ。外へ出られない形が、欠けを見分けられるかを見るために、欠けた物も起こす。
 *
 *   isolated     起動の旗・管理の policy・resolver 無し (本番と同じ形)
 *   open         旗も policy も無く、resolver が在る (service worker のための旗だけ)。対照
 *   noLoopback   旗から `<-loopback>` を抜いた物 (loopback が proxy の外に残る)
 *   noPolicy     旗だけで、policy が無い物 (WebRTC の UDP が出る)
 *   controlOpen  旗の proxy の外に、制御用の待ち受けの番号も置いた物 (ページから、頼みを受ける待ち受けに届く)
 *
 * open に渡す resolver は、同じ network に置く使い捨ての container (resolver.ts)。試験の 2 つの名前だけに
 * 答え、どこへも回さない。network が配る resolver は名前を外へ回すので、使わない。
 *
 * isolated と open は、Chromium の net-log を container の中の file に書く (名前を引いたか・UDP を
 * 送ったかを、試験が読む)。
 *
 * 環境変数:
 *   FIDELITY_E2E_CHROMIUM_IMAGE  Chromium の image (CDP を 9222 で待ち受け、CHROMIUM_EXTRA_ARGS の旗を
 *                                Chromium に渡す物)。要る。
 *   FIDELITY_E2E_NODE_IMAGE      resolver を動かす image (node 26)。既定は docker.io/library/node:26-alpine。
 *   FIDELITY_E2E_CONTAINER_CLI   container を動かす命令。既定は `container` (Apple Container)。
 *
 * network の番地は固定 (見本の WACZ のページが、この番地の待ち受けへ繋ごうとするため)。
 * host だけに届く network を作れる事が要る (`container network create --internal`)。
 */
import { execFile } from "node:child_process";
import { Resolver } from "node:dns/promises";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { TestProject } from "vitest/node";
import { isolationArgs, MANAGED_POLICY, replayOrigin } from "../../src/replay/chromium.js";
import { ANSWERS } from "./resolver.js";

const run = promisify(execFile);

/** network の番地。host (この試験を流す側) は .1。 */
const SUBNET = "192.168.212.0/24";
const HOST = "192.168.212.1";
const REPLAY_PORT = 18513;
/** サービスの試験が、制御用の待ち受けを置く番号 (controlOpen の旗に書くので、決めておく)。 */
const CONTROL_PORT = 18519;
/** CDP を、host の loopback のこの番号から出す (isolated から順に)。 */
const CDP_PORT = 19531;
/** resolver の source の在る folder。container に、読むだけで渡す。 */
const RESOLVER_DIR = fileURLToPath(new URL(".", import.meta.url));
/** Chromium の image が、管理の policy を読む folder。 */
const POLICY_DIR = "/etc/chromium/policies/managed";

/** Chromium が net-log を書く、container の中の file。 */
export const NET_LOG = "/tmp/net-log.json";

export interface Stack {
  /** 再生用の待ち受けを置く住所 (Chromium から見た住所と同じ)。 */
  address: { host: string; port: number };
  /** サービスの試験が、制御用の待ち受けを置く住所 (同じ host の、別の番号)。 */
  control: { host: string; port: number };
  /** Chromium ごとの、CDP の待ち受け。 */
  cdp: Record<Variant, string>;
  /** container を動かす命令と、Chromium ごとの container の名 (net-log を読む・住所を引くのに使う)。 */
  cli: string;
  containers: Record<Variant, string>;
}

export type Variant = "isolated" | "open" | "noLoopback" | "noPolicy" | "controlOpen";

declare module "vitest" {
  interface ProvidedContext {
    stack: Stack;
  }
}

const waitForCdp = async (url: string): Promise<void> => {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const ok = await fetch(`${url}/json/version`)
      .then((response) => response.ok)
      .catch(() => false);
    if (ok) return;
    if (Date.now() >= deadline) throw new Error(`Chromium が起きない: ${url}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
};

/**
 * resolver の container の住所。host から 1 度問うて、答えるのを見てから返す (答えない resolver は、試験の中では
 * Chromium の側の誤りに見える)。
 */
const resolverAddressOf = async (cli: string, name: string, image: string): Promise<string> => {
  const [known, expected] = Object.entries(ANSWERS)[0]!;
  const deadline = Date.now() + 15_000;
  for (;;) {
    // すぐ終わった container は、--rm で消えていて inspect が落ちる
    const { stdout } = await run(cli, ["inspect", name]).catch(() => ({ stdout: "" }));
    // .0 (network) と .1 (host) のほか
    const address = /\b192\.168\.212\.(?![01]\b)\d+\b/.exec(stdout)?.[0];
    if (address !== undefined) {
      const resolver = new Resolver({ timeout: 1_000, tries: 1 });
      resolver.setServers([address]);
      const answer = await resolver.resolve4(known).catch(() => []);
      if (answer[0] === expected.join(".")) return address;
    }
    if (Date.now() >= deadline) {
      throw new Error(`対照の resolver が答えない (image: ${image}。node 26 が要る)`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
};

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const image = process.env["FIDELITY_E2E_CHROMIUM_IMAGE"];
  if (image === undefined || image === "") {
    throw new Error("FIDELITY_E2E_CHROMIUM_IMAGE に、Chromium の image を渡すこと");
  }
  const nodeImage = process.env["FIDELITY_E2E_NODE_IMAGE"] ?? "docker.io/library/node:26-alpine";
  const cli = process.env["FIDELITY_E2E_CONTAINER_CLI"] ?? "container";
  const id = String(Date.now() % 1_000_000);
  const network = `fidelity-e2e-${id}`;
  const address = { host: HOST, port: REPLAY_PORT };
  const secure = `--unsafely-treat-insecure-origin-as-secure=${replayOrigin(address)}`;
  const full = isolationArgs(address);

  const policyDir = await mkdtemp(join(tmpdir(), "capture-fidelity-e2e-policy-"));
  await writeFile(join(policyDir, "capture-fidelity.json"), JSON.stringify(MANAGED_POLICY));

  const netLog = [`--log-net-log=${NET_LOG}`, "--net-log-capture-mode=Default"];
  const variants: { key: Variant; args: string[]; policy: boolean; dns: boolean }[] = [
    { key: "isolated", args: [...full, ...netLog], policy: true, dns: false },
    { key: "open", args: [secure, ...netLog], policy: false, dns: true },
    {
      key: "noLoopback",
      args: full.map((arg) => arg.replace("<-loopback>;", "")),
      policy: true,
      dns: false,
    },
    { key: "noPolicy", args: full, policy: false, dns: false },
    {
      key: "controlOpen",
      args: full.map((arg) =>
        arg.startsWith("--proxy-bypass-list=") ? `${arg};${HOST}:${String(CONTROL_PORT)}` : arg,
      ),
      policy: true,
      dns: false,
    },
  ];

  const started: string[] = [];
  const teardown = async (): Promise<void> => {
    // 名指して止める (--rm で起こしてあるので、止めれば消える)
    for (const name of started) await run(cli, ["stop", name]).catch(() => undefined);
    await run(cli, ["network", "delete", network]).catch(() => undefined);
    await rm(policyDir, { recursive: true, force: true });
    const left = await run(cli, ["ls", "-a"]).then((result) =>
      result.stdout.split("\n").filter((line) => line.includes(network)),
    );
    if (left.length > 0) console.error(`残っている container:\n${left.join("\n")}`);
  };

  try {
    await run(cli, ["network", "create", "--internal", "--subnet", SUBNET, network]);
    const resolver = `${network}-resolver`;
    await run(cli, [
      ...["run", "-d", "--rm", "--name", resolver, "--network", network, "--no-dns"],
      ...["-c", "1", "-m", "256M", "-v", `${RESOLVER_DIR}:/e2e:ro`],
      ...[nodeImage, "node", "/e2e/resolver.ts"],
    ]);
    started.push(resolver);
    const resolverAddress = await resolverAddressOf(cli, resolver, nodeImage);
    const cdp: Partial<Stack["cdp"]> = {};
    const containers: Partial<Stack["containers"]> = {};
    for (const [index, variant] of variants.entries()) {
      const name = `${network}-${String(index + 1)}`;
      const port = CDP_PORT + index;
      await run(cli, [
        "run",
        "-d",
        "--rm",
        "--name",
        name,
        "--network",
        network,
        "-c",
        "2",
        "-m",
        "2G",
        "-p",
        `127.0.0.1:${String(port)}:9222`,
        ...(variant.policy ? ["-v", `${policyDir}:${POLICY_DIR}`] : []),
        // 対照のほかには resolver を渡さない (名前を引く問い合わせの行き先を、作らない)
        ...(variant.dns ? ["--dns", resolverAddress] : ["--no-dns"]),
        "-e",
        `CHROMIUM_EXTRA_ARGS=${variant.args.join(" ")}`,
        image,
      ]);
      started.push(name);
      cdp[variant.key] = `http://127.0.0.1:${String(port)}`;
      containers[variant.key] = name;
    }
    await Promise.all(Object.values(cdp).map(waitForCdp));
    project.provide("stack", {
      address,
      control: { host: HOST, port: CONTROL_PORT },
      cdp: cdp as Stack["cdp"],
      cli,
      containers: containers as Stack["containers"],
    });
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}
