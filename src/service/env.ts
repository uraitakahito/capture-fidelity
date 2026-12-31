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

/** token の、いちばん短い長さ。守りは、この 1 つの値だけに掛かっている (`openssl rand -hex 32` は 64 字)。 */
export const MIN_TOKEN_LENGTH = 32;

/**
 * 頼みの token に使える字か。使えなければ、その訳を返す。見出しに載らない字が在ると、どの頼みも合わない。
 */
export const tokenProblem = (token: string): string | undefined => {
  if (!/^[\x21-\x7e]+$/.test(token)) return "空白を含まない ASCII の字で書く";
  if (token.length < MIN_TOKEN_LENGTH) return `${String(MIN_TOKEN_LENGTH)} 字以上で書く`;
  return undefined;
};
