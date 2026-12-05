/**
 * The Access Token the desktop renderer asks for.
 *
 * The page cannot mint a credential, so on a fresh install the shell is the only
 * place the first one can come from. Two things made that fail before: the answer
 * was read before the server reported ready, and the token a previous run kept on
 * disk was never offered at all.
 *
 * Nothing here touches Electron, so the order below is testable on its own.
 */

/** Where the answer can come from. */
export interface RendererTokenSource {
  /** The token this run minted; read after the wait, never before. */
  readonly accessToken: () => string | undefined;
  /** Keep the token, so a later run can present it. */
  readonly rememberToken: (token: string) => void;
  /** The token a previous run kept. */
  readonly storedToken: () => string | undefined;
  /** Resolves when the server reports ready; rejects when it did not start. */
  readonly waitForServer: () => Promise<unknown>;
}

/**
 * Answer one renderer request for its Access Token.
 *
 * @param source - Where the token can come from.
 * @returns The token to present, or `undefined` when there is none yet.
 */
export const resolveRendererToken = async (
  source: RendererTokenSource
): Promise<string | undefined> => {
  try {
    await source.waitForServer();
  } catch {
    // A server that never started still leaves whatever a previous run kept, and
    // a page that waits on a rejected request never reaches the sign-in screen.
  }

  const minted = source.accessToken();

  if (minted !== undefined) {
    source.rememberToken(minted);

    return minted;
  }

  return source.storedToken();
};
