---
title: capture-fidelity
description: アーカイブしたページを再生し、撮った時の絵と比べて、どれだけ忠実に再生できるかを確かめます。
---

capture-fidelity は、アーカイブしたページが、どれだけ忠実に再生できるかを確かめます。WACZ（Web Archive Collection Zipped。アーカイブしたページを収めた 1 つの ZIP file）を再生し、撮った時の絵と比べて、「同じ」「違いあり」「判じられない」のどれかを出します。これを「再生の確かめ」と呼びます。capture-fidelity は Web Capture の一部です。

## 再生の確かめがする事

BrowserHive（Web Capture の内、ページを撮る部分）が書いた WACZ について、再生の確かめは次の 3 つをします。

1. BrowserHive がページの読み込みの直後に撮った絵と、その撮り方（窓の大きさ・倍率（device pixel ratio）・待った長さ・どの Chromium か）を読みます。
2. ページを、[capture-player](https://github.com/uraitakahito/capture-player) のビューアで再生します。再生する Chromium は、ビューアとその WACZ 1 本を出す待ち受けのほかには、どこにも届きません。
3. 再生の絵を同じ撮り方で撮り、2 枚を画素ごとに比べます。ひとりでに動く所（動画・canvas・動いている animation）は、比べる所から外します。

## 3 つの結果

| 結果         | `report.json` の値 | 意味                                                                                                                                                      |
| ------------ | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 同じ         | `same`             | 再生が、撮った時の絵と合っています。                                                                                                                      |
| 違いあり     | `differs`          | 再生が合っていません。または、ビューアがアーカイブの中にページを見つけられませんでした。                                                                  |
| 判じられない | `undetermined`     | 2 枚を比べられません。撮った時の絵が無い・Chromium のバージョンが違う・再生に失敗した・再生の待ちが何度も延びた・ページの動く所が広すぎる、のどれかです。 |

3 つの境をどこに引くかは、[判定の線](/thresholds/)のページに在ります。

結果は、1 度の再生で見えた物についての物です。初めの再生が「違いあり」になった時だけ、[2 度の再生](/thresholds/#違いありは2-度の再生で決める)で決めます。待ちが延びた再生は、[数えません](/thresholds/#延びた再生は数えない)。ビューアは、どのページも毎回同じに見せるわけではありません。たとえば、部品を同期の XMLHttpRequest で読むページは、開くたびに、その部品が出る時と出ない時が在ります。結果は、その時に見えた物のとおりに出ます。

## 比べない場合

次の WACZ は、再生をせずに、結果を「判じられない」にします。

- 撮った時の絵が無い
- 再生する Chromium のバージョンが、撮った Chromium のバージョンと違う
- 撮った時の待ち方の記録が無い

## 次に読むページ

- **[命令で確かめる](/check/)** — 手元の WACZ に、命令で再生の確かめを流します。
- **[サービス](/service/)** — HTTP で、WACZ 1 本ずつの再生の確かめを頼みます。
- **[外へ出られない形](/isolation/)** — 再生する Chromium は、外へ届いてはいけません。その作り方と、確かめ方です。
- **[判定の線](/thresholds/)** — 3 つの線と、その既定と、既定の出どころです。
- **[開発](/development/)** — 検査・本物の Chromium に当てる試験・ビューアの固定・release です。

## 関わる project

- [capture-player](https://github.com/uraitakahito/capture-player) — capture-fidelity がアーカイブの再生に使うビューアです。
- [capture-ledger](https://github.com/uraitakahito/capture-ledger) — 何を撮ったかを記録します。

## ライセンス

[Unlicense](https://github.com/uraitakahito/capture-fidelity/blob/main/LICENSE) です。取ってくるビューアは AGPL-3.0-or-later で、この repository の一部ではありません。[NOTICE.md](https://github.com/uraitakahito/capture-fidelity/blob/main/NOTICE.md) を見てください。
