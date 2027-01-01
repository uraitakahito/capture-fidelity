---
title: サービス
description: capture-fidelity を、頼まれた WACZ を 1 本ずつ確かめるサービスとして動かします。旗・2 つの待ち受け・POST /checks・誤り・image・手元の一式です。
---

`node dist/main.js serve` は、WACZ（Web Archive Collection Zipped。アーカイブしたページを収めた 1 つの ZIP file）を 1 本ずつ確かめる頼みを待ちます。[`check`](/check/) と同じ、外へ出られない形の Chromium が要ります。Chromium には頼みのたびに繋ぎ直し、そのたびに[外へ出られない形](/isolation/)を確かめます。

```sh
node dist/main.js serve --cdp http://127.0.0.1:9222 --replay 192.0.2.1:18513 \
  --wacz-origin http://store.example:8333
```

## 旗と環境変数

どの旗も、代わりに環境変数で渡せます。

| 旗                   | 環境変数                    | 既定               | 意味                                                                                                                                                                                      |
| -------------------- | --------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--cdp`              | `FIDELITY_CDP_URL`          | （必ず要る）       | Chromium の CDP（Chrome DevTools Protocol）の待ち受けです。                                                                                                                               |
| `--replay`           | `FIDELITY_REPLAY`           | （必ず要る）       | 再生用の待ち受けの `host:port` です。Chromium から見た住所で書きます。                                                                                                                    |
| `--replay-listen`    | `FIDELITY_REPLAY_LISTEN`    | `--replay` の host | 再生用の待ち受けを置く、手元の住所です。Chromium から見た住所と違う時に渡します（port を外に出している時など）。                                                                          |
| `--self`             | `FIDELITY_SELF`             | 選ぶ               | Chromium から見た、このサービスの住所です。外へ出られない形の確かめが、ここに確かめ用の待ち受けを置きます。渡さなければ、手元の interface から、`--replay` と同じ subnet の物を選びます。 |
| `--control`          | `FIDELITY_CONTROL`          | `127.0.0.1:18500`  | 制御用の待ち受けを置く `host:port` です。                                                                                                                                                 |
| `--wacz-origin`      | `FIDELITY_WACZ_ORIGIN`      | （必ず要る）       | WACZ を取ってよい、ただ 1 つの origin（`http://host:port`）です。                                                                                                                         |
| `--max-wacz-bytes`   | `FIDELITY_MAX_WACZ_BYTES`   | 268435456          | 受ける WACZ の、いちばん大きい大きさです。                                                                                                                                                |
| `--fetch-timeout-ms` | `FIDELITY_FETCH_TIMEOUT_MS` | 30000              | WACZ を取るのに使ってよい長さです。                                                                                                                                                       |

`FIDELITY_TOKEN`（必ず要る。32 字以上）は、頼む側が `POST /checks` に付ける token です。旗では受けません。旗は、process の一覧に見えるためです。

値が空の環境変数は、無い物として扱います。

サービスは、鍵を持ちません。頼む側が、サービスがそのまま取れる URL（署名付きの URL）を渡します。サービスは、その URL を log に出さず、答えにも載せません。

## 2 つの待ち受け

- **再生用の待ち受け**は、ビューアと、確かめる WACZ を、Chromium に出します。`--replay` は Chromium から見た住所で、`--replay-listen` は、それと違う時の、手元の住所です。
- **制御用の待ち受け**は、頼みを受けます。`--control` が、置く住所です。

制御用の待ち受けにも、Chromium の CDP の待ち受けにも、再生するページから届いてはいけません。サービスは、確かめのたびに、届かない事を Chromium の中から確かめます。前の繋ぎが残した browser context が在れば、それも閉じます。その Chromium は、このサービスだけが使う物として扱います。

制御用の待ち受けは、3 つの頼みに答えます。

| 頼み             | 答え                                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`   | `{"status":"ok"}`                                                                                                                               |
| `GET /__version` | 自分のバージョン・再生の確かめのバージョン（ビューアの tag と、判定の決まりのバージョン）・判定の線・届く Chromium（届かなければ `null`）です。 |
| `POST /checks`   | WACZ 1 本を確かめます。1 度に 1 件だけです。                                                                                                    |

## `POST /checks`

### 頼み

```http
POST /checks
authorization: Bearer <FIDELITY_TOKEN>
content-type: application/json
```

```json
{ "waczUrl": "…", "attemptId": "…", "version": { "viewer": "v0.15.0", "judge": 5 } }
```

`version` は、頼む側が `/__version` から読んだ値です。今の値と合わなければ、頼みを断ります。結果が、違うバージョンの物として記録される事を防ぎます。

token は、頼む側でない所から来た頼みを断ります。再生するページは制御用の待ち受けに届きませんが、サービスと同じ network に居る物は届くためです。`GET /healthz` と `GET /__version` は token 無しで答えるので、その network に居る物は、バージョンを読めます。

### 答え

結果は、`200` で返ります。載る物は次のとおりです。

- 判定（「同じ」「違いあり」「判じられない」）
- 数
- `attempts`。再生した回ごとの結果です（「違いあり」になったページは、[2 度再生します](/thresholds/#違いありは2-度の再生で決める)。待ちが延びた再生は、[数えずにし直します](/thresholds/#延びた再生は数えない)）
- 再生で失敗した要求（URL は、query を落とした物）
- 撮った時の絵が、WACZ の中のどこに在るか（位置と長さ）
- 判定に要る絵。base64 にした WebP です。`replayed` と、判定が「同じ」でなければ `diff` が載ります。比べる絵が無かった時は、1 枚も載りません。

頼む側が繋ぎを閉じたら、確かめをやめます。

### 誤り

結果のほかは、全て誤りです。形は `{"error": "<語>"}` で、URL は載りません。

| 状態 | `error`                                                                  | やり直して通りうるか                                        |
| ---- | ------------------------------------------------------------------------ | ----------------------------------------------------------- |
| 400  | `bad-request`, `url-not-allowed`                                         | 通りません。                                                |
| 401  | `unauthorized`                                                           | 通りません。token が無いか、違います。                      |
| 409  | `version-mismatch`（答えに、今の `version` が載ります）                  | 通りません。`/__version` を読み直してください。             |
| 422  | `wacz-unreadable`, `wacz-too-large`, `wacz-redirected`, `wacz-not-found` | 通りません。                                                |
| 429  | `busy`                                                                   | 通りえます。少し後に、やり直してください。                  |
| 500  | `internal`                                                               | 分かりません。サービスの不具合です。                        |
| 502  | `wacz-forbidden`, `wacz-unreachable`, `wacz-timeout`                     | 通りえます。`wacz-forbidden` は、URL を出し直してください。 |
| 503  | `chromium-unavailable`, `not-isolated`, `replay-unreachable`             | 通りえます。直った後に、やり直してください。                |

## `GET /__version`

答えには、サービス自身のバージョン・再生の確かめのバージョン・判定の線・届く Chromium（届かなければ `null`）が載ります。

再生の確かめのバージョンは、ビューアの tag と、判定の決まりのバージョンの組です。頼む側は、ここで読んだ値を、`POST /checks` のたびに送り返します。サービスは、いつも既定の[判定の線](/thresholds/)を使います。既定の線は、判定の決まりのバージョンの一部です。

## container の image

repository の `Dockerfile` が、サービスの image を作ります。image が動かす命令は `node dist/main.js` で、何も渡さなければ `serve` を動かします。

- **ビューアが入っています。** capture-player のビューア（AGPL-3.0-or-later）を、build の時に capture-player の release から取り、`viewer.lock.json` と照らします。ビューアのライセンスの文と、source の在り処を書いた file と、repository の `NOTICE.md` も入っています。
- **絵の部品の license を持ちます。** 絵の部品が読み込む、組み上げ済みの libvips は LGPL-3.0-or-later です。image は、その中身とバージョンの一覧と、LGPL-3.0・GPL-3.0 の本文（`licenses/`）を持ちます。source の在り処は `NOTICE.md` に在ります。どれかが欠けると、build が落ちます。
- **Chromium は入っていません。** サービスは、別の container で動く、外へ出られない形の Chromium に繋ぎます。
- **build の引数。** `GIT_TAG` と `GIT_REV` は、`GET /__version` が `tag` と `revision` として答える値です。
- **待ち受け。** container の中では、2 つの待ち受けとも、どの interface でも待ち受けます（`FIDELITY_CONTROL=0.0.0.0:18500`・`FIDELITY_REPLAY_LISTEN=0.0.0.0`）。誰が届くかは、port の出し方で決まります。
- **既定の無い値。** `FIDELITY_REPLAY`・`FIDELITY_CDP_URL`・`FIDELITY_WACZ_ORIGIN`・`FIDELITY_TOKEN` には既定が在りません。container を起こす側が決めます。

## 手元の一式

`scripts/stack.sh` は、手元の一式を起こし、止めます。一式は、サービスと、再生に使う外へ出られない形の Chromium です。それぞれが別の container で、host だけに届く network の上で動きます。

```sh
export FIDELITY_CHROMIUM_IMAGE=…   # BrowserHive が撮るのに使う Chromium の image
export FIDELITY_WACZ_ORIGIN=http://192.168.214.1:8333
export FIDELITY_TOKEN="$(openssl rand -hex 32)"
pnpm run build                     # stack.sh が、Chromium の旗と policy を出すのに使います
scripts/stack.sh build
scripts/stack.sh up
curl http://127.0.0.1:18500/healthz
scripts/stack.sh down
```

| 命令                      | する事                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------ |
| `scripts/stack.sh build`  | サービスの image を作ります。                                                        |
| `scripts/stack.sh up`     | サービスを起こし、次に Chromium を起こして、サービスが Chromium に届くまで待ちます。 |
| `scripts/stack.sh down`   | 両方を止め、network を消します。                                                     |
| `scripts/stack.sh status` | 動いている物を見せます。                                                             |

| 環境変数                  | 既定                   | 意味                                                                                                                                                                                                                                                                               |
| ------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FIDELITY_CHROMIUM_IMAGE` | （`up` に必ず要る）    | BrowserHive が撮るのに使う Chromium の image です。CDP を 9222 番の port で出し、`CHROMIUM_EXTRA_ARGS` を Chromium に渡します。tag か digest で書きます。                                                                                                                          |
| `FIDELITY_WACZ_ORIGIN`    | （`up` に必ず要る）    | WACZ を取ってよい、ただ 1 つの宛先です。`http://host:port` の形で書きます。`FIDELITY_STORE_NETWORK` を渡す時は、その network での保管庫の名で書きます。渡さない時は、保管庫が host の上に在り、network の gateway の住所（既定では `192.168.214.1`）で待ち受けている事が要ります。 |
| `FIDELITY_TOKEN`          | （`up` に必ず要る）    | 頼む側が `POST /checks` に付ける token です。                                                                                                                                                                                                                                      |
| `FIDELITY_STORE_NETWORK`  | （無し）               | 保管庫が居る、既に在る container の network です。サービスは、host だけに届く network のほかに、ここにも居ます。Chromium は居ません。                                                                                                                                              |
| `FIDELITY_IMAGE`          | `fidelity-service:dev` | サービスの image です。                                                                                                                                                                                                                                                            |
| `FIDELITY_STACK_SUBNET`   | `192.168.214.0/24`     | host だけに届く network の /24 です。                                                                                                                                                                                                                                              |
| `FIDELITY_CONTROL_PORT`   | `18500`                | 制御用の待ち受けの port です。host の loopback に出ます。                                                                                                                                                                                                                          |
| `FIDELITY_CONTAINER_CLI`  | `container`            | container の命令です（既定は Apple Container）。                                                                                                                                                                                                                                   |

2 つが互いを見つける仕組みは、次のとおりです。Chromium の起動の旗は、再生用の待ち受けを名指しします。サービスには、Chromium の CDP の住所を渡します。どちらも、起きる前に相手の住所が要ります。そのために host へ出す物は在りません。2 つは network の中でじかに話します。新しい network は住所を順に配るので、先に起こすサービスは `.2`、Chromium は `.3` になります。script は、起こした後にそれを確かめ、違えば止めます。host へ出すのは、制御用の待ち受けの loopback だけです。CDP は、どこにも出しません。

`FIDELITY_STORE_NETWORK` を渡すと、サービスは口を 2 つ持ち、その network に居る物から制御用の待ち受けに届きます。それを断るのが token です。再生用の待ち受けは、host だけに届く側の住所にしか置きません。サービスは packet を中継しないので、Chromium の出口にはなりません。

Chromium を外へ出さない物は、起動の旗と管理の policy（どちらも `node dist/main.js chromium …` が出すので、先に `pnpm run build` を流します）・host だけに届く network・DNS（Domain Name System）の resolver を渡さない事です。Chromium の image は、取り込みに使った物と同じ物を使います。Chromium のバージョンが違うと、再生の確かめは「判じられない」になります。それぞれの説明は、[外へ出られない形](/isolation/)のページに在ります。
