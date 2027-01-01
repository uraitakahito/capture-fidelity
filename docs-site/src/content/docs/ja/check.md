---
title: 命令で確かめる
description: 手元の WACZ に、命令で再生の確かめを流します。打ち方と、出る物と、終わりの値です。
---

`check` は、1 本か、それより多くの WACZ（Web Archive Collection Zipped。アーカイブしたページを収めた 1 つの ZIP file）に再生の確かめを流し、報告を書きます。

## 流す前に要る物

- **外へ出られない形の Chromium。** 再生するページは、よそで書かれた script を動かします。そのため、再生する Chromium は、外へ届いてはいけません。capture-fidelity は Chromium を起こしません。CDP（Chrome DevTools Protocol）で繋ぎ、その Chromium が外へ出られない形でなければ、再生を断ります。起こし方は、[外へ出られない形](/isolation/)のページに在ります。
- **build と、ビューア。**

  ```sh
  pnpm run build
  pnpm run viewer:fetch
  ```

## 打ち方

```sh
node dist/main.js check a.wacz b.wacz --cdp http://127.0.0.1:9222 --replay 192.0.2.1:18513 --out out
```

| 旗         | 意味                                                                       |
| ---------- | -------------------------------------------------------------------------- |
| `--cdp`    | Chromium の CDP の待ち受けです。                                           |
| `--replay` | 再生用の待ち受けを置く `host:port` です。Chromium から見た住所で書きます。 |
| `--out`    | 報告を書く folder です。                                                   |

`--tolerance`・`--max-different`・`--min-compared` は、判定の線を決めます。[判定の線](/thresholds/)のページを見てください。

`check` は、流すたびに、Chromium が外へ出られない形かを先に確かめます。そうでなければ、1 本も再生しません。

## 出る物

- **WACZ 1 本につき 1 行**を出します。
- **`out/index.html`**。流した全部の報告です。
- **WACZ ごとの `report.json` と、絵 3 枚**。撮った時の絵・再生の絵・2 枚の違いの絵です。

`report.json` の結果は、`same`・`differs`・`undetermined` のどれかです。それぞれの意味は、[概要](/)のページに在ります。`attempts` には、再生した回ごとの結果が載ります。「違いあり」になったページは、[2 度再生します](/thresholds/#違いありは2-度の再生で決める)。

## 終わりの値

| 値  | 意味                                                                   |
| --- | ---------------------------------------------------------------------- |
| 0   | 済みました。結果には依りません。全部が「違いあり」でも 0 です。        |
| 1   | 断りました。訳を出します。読めない WACZ が 1 本でも在った時も 1 です。 |
| 2   | 打ち方が違います。                                                     |

読めない file は飛ばし、命令は 1 で終わります。報告には、残りの分が載ります。
