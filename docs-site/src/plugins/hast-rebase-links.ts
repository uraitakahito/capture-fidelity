// 本文の中の、根から書いたリンク (/page/) に base を付け、/ja/ の下のページからの
// リンクには locale も入れる、Sätteri の HAST の plugin。
//
// Starlight の sidebar や nav は slug を通るので base と locale を知っているが、
// 本文に書いた [text](/page/) はそのまま出る。ここで直す。
// asset (最後の区切りに拡張子を持つ href) には、base だけを付ける。
// もう base の付いたリンクには、重ねて付けない。
//
// frontmatter (hero.actions.link など) は、ここを通らない。木に来るのは本文だけ
// なので、そちらは /capture-fidelity/page/ と直に書く。
import { fileURLToPath } from "node:url";
import { defineHastPlugin } from "satteri";

const BASE = "/capture-fidelity";

export default defineHastPlugin({
  name: "rebase-links",
  element: {
    // 見る要素を宣言する。
    filter: ["a"],
    visit(node, ctx) {
      const href = node.properties?.href;
      if (typeof href !== "string") return;
      // Leave links that already carry the base alone.
      if (
        !href.startsWith("/") ||
        href.startsWith("//") ||
        href.startsWith(`${BASE}/`) ||
        href === BASE
      ) {
        return;
      }
      // 日本語のページかどうかは、file の path で決める。unified の `file.path` に
      // あたるのが ctx.fileURL。**公式の説明には載っておらず、型の定義にしか
      // 出てこない**ので、undefined になっていないかは実物で確かめること。
      const path = ctx.fileURL ? fileURLToPath(ctx.fileURL) : "";
      const inJa = /[\\/]docs[\\/]ja[\\/]/.test(path);
      const lastSeg = href.split(/[?#]/)[0].split("/").pop() ?? "";
      const isAsset = lastSeg.includes(".");
      const locale = inJa && !isAsset && !href.startsWith("/ja/") && href !== "/ja" ? "/ja" : "";
      // 直に入れる (node.properties.href = …) のは arena に届かない。setProperty だけ。
      ctx.setProperty(node, "href", BASE + locale + href);
    },
  },
});
