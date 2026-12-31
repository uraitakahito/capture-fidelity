/**
 * 環境変数を読む。**空の字は、無い物として扱う** (compose の `${X:-}` の形は、空の字を渡す。空の字を
 * 値として使うと、待ち受けを置く口が「どの口でも」になる、といった取り違えが起きる)。
 */
export const readEnv = (
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined => {
  const value = env[name];
  return value === undefined || value.trim() === "" ? undefined : value;
};
