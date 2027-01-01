---
title: 開発
description: 検査・本物の Chromium に当てる試験・ビューアの固定の替え方・この site の build・release の手順です。
---

Node 26 と pnpm（バージョンは `package.json` に在ります）を使います。

```sh
pnpm install
pnpm run check          # 型・lint・書式・試験・build
pnpm run viewer:fetch   # 固定した capture-player のビューアを viewer/ に取る
```

## ビューアの固定

ビューアは、repository に入っていません。`pnpm run viewer:fetch` が、[capture-player](https://github.com/uraitakahito/capture-player) の release から `viewer/`（git は無視します）に取ります。`viewer.lock.json` と合わない物は、断ります。

ビューアは、`viewer.lock.json` が tag・commit・SHA-256 で固定しています。固定を替える時は、`pnpm run viewer:update -- vX.Y.Z` を流し、[NOTICE.md](https://github.com/uraitakahito/capture-fidelity/blob/main/NOTICE.md) のバージョンも合わせます。

## 本物の Chromium に当てる試験

`pnpm run test:e2e` は、[test/fixtures](https://github.com/uraitakahito/capture-fidelity/blob/main/test/fixtures/README.md) のアーカイブを、本物の Chromium で再生します。見るのは、次の 4 つです。

- 結果
- 外へ出られない形の Chromium が、何も外へ出さない事（旗の無い Chromium・loopback の決まりの無い Chromium・policy の無い Chromium を断る事も）
- 1 つの再生が、次の再生に何も残さない事
- サービスが HTTP で答える事（ページから制御用の待ち受けに届く Chromium を断る事も）

試験は、host だけに届く network の上に、使い捨ての Chromium の container を 5 つ起こし、終わったら消します。そのうち 1 つは守りの無い対照で、名前を引けます。6 つ目の container は、そのための小さな resolver で、試験の 2 つの名前だけに答え、どこへも回しません。要る物は、次のとおりです。

- 先に `pnpm run viewer:fetch`
- host だけに届く network を作れる container の runtime（Apple Container の `container network create --internal` に合わせて書いてあります。命令の名は `FIDELITY_E2E_CONTAINER_CLI` で渡します）
- `FIDELITY_E2E_CHROMIUM_IMAGE`: CDP（Chrome DevTools Protocol）を 9222 番の port で出し、`CHROMIUM_EXTRA_ARGS` を Chromium に渡す、Chromium の image
- resolver を動かす Node.js 26 の image（`FIDELITY_E2E_NODE_IMAGE`。既定は `docker.io/library/node:26-alpine`）

この試験は、`pnpm run check` に入っていません。CI でも流しません。

`test/fixtures` の中身は、全て作り物です。ページは capture-fidelity のために書いた物で、実在のサイトの写しではありません。

## この site

説明書は、`docs-site/` に在る、別の npm の project です。

```sh
npm ci --prefix docs-site  # checkout ごとに 1 度
pnpm run site:build        # site を docs-site/dist に建てる
pnpm run site:check        # 建ててから、2 つの言語のページと link を見る
```

ページは、`docs-site/src/content/docs/`（英語）と `docs-site/src/content/docs/ja/`（日本語）に、同じ file 名で置きます。日本語のページが無いと、何も言わずに英語のページが出ます。そのため、片方にしか無いページが在ると、`site:check` が落ちます。本文の link が site の外の path を指す時と、日本語のページの本文の link が英語のページを指す時も、落ちます。

## release

バージョンは、`package.json` の `version` です。tag は、そのバージョンの頭に `v` を付けた物です。

1. pull request で、`package.json` の `version` を `X.Y.Z` にします（release の最後の変更と一緒でも、それだけでも構いません）。
2. merge の後に、`main` のバージョンを確かめます（`node -p "require('./package.json').version"`）。その後、merge の commit に注釈つきの tag を打って、push します: `git tag -a vX.Y.Z -m "vX.Y.Z — summary"`
3. `Release` の workflow が、tag が `package.json` と合う事と、注釈つきである事を見て、`pnpm run check` を流し、tag の message から GitHub の release を作ります。`docs` の workflow が、同じ tag から、この site を公開します。

push した tag は、動かしません。release を直す時は、次のバージョンを出します。
