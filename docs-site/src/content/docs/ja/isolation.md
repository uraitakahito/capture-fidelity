---
title: 外へ出られない形
description: 再生する Chromium は、外へ届いてはいけません。そうする 4 つの事と、再生の前に確かめる事と、ビューアが止められない物です。
---

再生する Chromium は、外へ出られない形でなければなりません。届いてよいのは、再生用の待ち受け（ビューアと、確かめる WACZ 1 本を出す待ち受け）だけです。WACZ は Web Archive Collection Zipped の略で、アーカイブしたページを収めた 1 つの ZIP file です。

## なぜ要るか

再生するページは、よそで書かれた script を動かします。その script が、外へ届いてはいけません。確かめの頼みを受ける待ち受けにも、届いてはいけません。届くと、ページが、頼む側を装えます。

capture-fidelity は Chromium を起こしません。CDP（Chrome DevTools Protocol）で繋ぎ、その Chromium が外へ出られない形でなければ、再生を断ります。

## 外へ出られない形を作る 4 つの事

### 1. 起動の旗

```sh
node dist/main.js chromium args --replay <host:port>
```

この命令が、起動の旗を出します。`<host:port>` は、再生用の待ち受けを置く住所で、Chromium から見た住所で書きます。どの旗も空白を含まないので、環境変数 1 つに、空白で区切って渡せます。

旗がする事は、次のとおりです。

- `--proxy-server` を、誰も待ち受けていない所に向けます。proxy を通る要求は、みなそこで終わります。名前も引きに行きません。
- `--proxy-bypass-list` で、再生用の待ち受け 1 つだけを、proxy の外に置きます。その中の `<-loopback>` は、loopback をひとりでに proxy の外に置く決まりを外します。Chromium の container の中の CDP の待ち受けに、ページから届かせないためです。
- QUIC を使わせません。QUIC は UDP（User Datagram Protocol）を使い、UDP は proxy を通らないからです。
- WebRTC（Web Real-Time Communication）に、proxy を通らない UDP を使わせません。**これは、旗だけでは効きません。** 下の policy が要ります。
- 再生用の待ち受けは、素の HTTP です。service worker は安全な origin でしか動かないので、その origin 1 つだけを、安全な物として扱わせます。

### 2. 管理の policy

```sh
node dist/main.js chromium policy
```

この命令が、policy を JSON で出します。それを、Chromium が管理の policy を読む folder に、JSON の file として置きます（Debian の Chromium では `/etc/chromium/policies/managed/`）。

旗だけでは、WebRTC が UDP を出すのを止められません。止めるのは、この policy です。

### 3. host だけに届く network

Chromium が、動いている機械の外へ届かない network です。host だけに届く network か、サービスとだけ分け合う network を使います。

この network は、host そのものを隠しません。その上の container からは、host が全ての口で待ち受けている物に届きます。ページをそこから遠ざけるのは起動の旗で、下の確かめが、それを見ます。

### 4. resolver を渡さない

Chromium に、DNS（Domain Name System）の resolver を渡しません（Apple Container では `container run --no-dns`）。host だけに届く network でも、名前を外へ回す resolver を配る事が在ります。

## 再生の前に確かめる事

capture-fidelity は、初めの 2 つ（旗と policy）が効いているかを、再生の前に確かめます。[`check`](/check/) では、流すたびに確かめます。[サービス](/service/)では、頼みのたびに Chromium に繋ぎ直し、そのたびに確かめます。確かめが通るまで、WACZ を 1 本も再生しません。

network と resolver は、capture-fidelity の居る所からは見えません。この 2 つは、Chromium を起こす側の持ち物です。

確かめは、Chromium の中からします。Chromium の中のページが、次の所に、順に届こうとします。

| ページが試す事                                                     | こうならなければならない事                                           |
| ------------------------------------------------------------------ | -------------------------------------------------------------------- |
| このサービスの別の port（確かめのためだけに置く待ち受け）          | proxy が止めます。proxy の外に置いたのは、再生用の待ち受けだけです。 |
| loopback（Chromium 自身の CDP の待ち受けが在る所）                 | proxy が止めます。                                                   |
| 制御用の待ち受けと、Chromium の CDP の待ち受け（サービスの時だけ） | proxy が止めます。届くと、ページが、頼む側を装えます。               |
| 再生用の待ち受け                                                   | 答えます。答えなければ、渡した住所が違います。                       |
| このサービスの UDP の port（WebRTC で）                            | 何も届きません。管理の policy が効いている印です。                   |

初めの 3 つのどれかに届いた時・止めたのが proxy でなかった時・UDP で何かが届いた時は、再生しません。サービスは、`503` の `not-isolated` を返します。Chromium から再生用の待ち受けに届かない時は、`replay-unreachable` を返します。

[本物の Chromium に当てる試験](/development/)が、外へ出られない形の Chromium が何も外へ出さない事と、旗の無い Chromium・loopback の決まりの無い Chromium・policy の無い Chromium・ページから制御用の待ち受けに届く Chromium を断る事を見ます。

## ビューアが止められない物

ビューアは、再生するページに、アーカイブから答えます。ビューアの service worker が答えるのは、ページが普通に出す要求です。ページを外へ出さないのは、ビューアではありません。

試験用のページ `egress` は、アーカイブに無い待ち受けに、いくつもの手で届こうとします。`fetch`・画像・beacon・WebSocket・EventSource・sandbox の frame・worker・WebRTC・preconnect・WebTransport・Presentation API を、住所でも、在りもしない名前でも試します。ビューアは、その多くに、アーカイブから答えます。外へ出られない形でない Chromium で、ビューアをすり抜けるのは、WebRTC の通信と、名前を引く問い合わせです。

ページを止めるのは、ビューアではなく、上の 4 つの事です。
