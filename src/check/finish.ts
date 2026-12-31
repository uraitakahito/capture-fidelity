/**
 * 仕事の後始末の順: 仕事 → 報告を書く → 繋ぎを閉じる。どこで落ちても、後ろの段は必ず走らせ、
 * **初めに起きた誤り**を投げ直す。
 *
 * 仕事の途中で止まった時 (Chromium との繋ぎが切れた など) も、済んだ分の報告は残したい。その報告を
 * 書けなかった時に、書けなかった訳が、止まった元の訳に取って代わると、なぜ止まったかが分からなくなる。
 * 後から起きた誤りは、`warn` に 1 行で渡すだけにする。
 */
export const finishRun = async <T>(steps: {
  /** 仕事。終わりの値を返す。 */
  work: () => Promise<T>;
  /** 済んだ分の報告を書く。仕事が落ちた後にも呼ぶ。 */
  writeReport: () => Promise<void>;
  /** 繋ぎを閉じる。必ず呼ぶ。 */
  close: () => Promise<void>;
  /** 後から起きた誤り (初めの誤りに取って代わらせない物) を、1 行で受ける。 */
  warn: (line: string) => void;
}): Promise<T> => {
  const messageOf = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);
  let failed = false;
  let failure: unknown;
  let value: T | undefined;
  /** 初めの誤りだけを残す。後の誤りは、知らせるだけ。 */
  const fail = (error: unknown, what: string): void => {
    if (failed) {
      steps.warn(`${what}: ${messageOf(error)}`);
      return;
    }
    failed = true;
    failure = error;
  };
  try {
    value = await steps.work();
  } catch (error) {
    fail(error, "止まった");
  }
  try {
    await steps.writeReport();
  } catch (error) {
    fail(error, "報告を書けなかった");
  }
  try {
    await steps.close();
  } catch (error) {
    fail(error, "繋ぎを閉じられなかった");
  }
  if (failed) throw failure;
  return value as T;
};
