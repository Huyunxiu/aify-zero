import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import {
  ensureAccessToken,
  forgetAccessToken,
  readAccessToken,
  readAccessTokenFromUrl,
  readPastedCredential,
  readSignInTicketFromUrl,
  redeemSignInTicket,
  stripAccessTokenFromUrl,
  stripSignInTicketFromUrl,
  storeAccessToken,
} from "@workspace/ui/lib/transport/access-token";
import type { ReactNode, SyntheticEvent } from "react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * Check for an Access Token before the app mounts.
 *
 * Five entry points, in the order `ensureAccessToken` tries them:
 *
 * - This device already holds one: one authenticated probe is enough.
 * - The address carries `?token=...`, which an older link used: this device adopts
 *   it and the parameter goes away.
 * - The address carries `?ticket=...`: this device exchanges it for its own token.
 *   One exchange spends the ticket, so a retry reuses what the exchange returned.
 * - The desktop shell holds one for this run and hands it over the bridge.
 * - None of those: the page says where to get a link.
 */
type SignInStatus =
  | "anonymous"
  | "authenticated"
  | "checking"
  | "expired"
  | "unreachable";

/** The server may start a few seconds after the page; the window matches the channel. */
const CHECK_INTERVAL_MS = 500;

const MAX_ATTEMPTS = 20;

/**
 * Ask the server whether a token works.
 *
 * The probe must be an authenticated route: `/health` answers a liveness question
 * and never looks at the credential, so a revoked token would pass it.
 *
 * @param token - The token to present.
 * @returns `true` when it is good, `false` when it is refused, `undefined` when the
 * server did not answer.
 */
const probe = async (token: string): Promise<boolean | undefined> => {
  let response: Response;

  try {
    response = await fetch(new URL("api/rpc/lang", document.baseURI), {
      body: "{}",
      cache: "no-store",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      method: "POST",
    });
  } catch {
    return undefined;
  }

  if (response.ok) {
    return true;
  }

  return response.status === 401 ? false : undefined;
};

interface SignInGateProps {
  readonly children: ReactNode;
}

export const SignInGate = ({ children }: SignInGateProps) => {
  const { t } = useTranslation();
  const [status, setStatus] = useState<SignInStatus>("checking");
  const [pasted, setPasted] = useState("");
  const [pasting, setPasting] = useState(false);
  const [refused, setRefused] = useState(false);
  // A pasted link that works sends the check round again, so the token it bought
  // goes through the same probe as one from the address bar.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const settle = (next: SignInStatus): void => {
      if (!cancelled) {
        setStatus(next);
      }
    };

    // A ticket buys one exchange, so a retry must reuse the token it produced
    // rather than exchange again.
    let exchanged: string | undefined;

    // After a refused token, the address gets one more credential to try.
    let triedUrlCredential = false;

    const run = async (): Promise<void> => {
      // The address carried a ticket, so a dead credential means the link
      // expired rather than that this device never had one.
      const hadTicket = readSignInTicketFromUrl() !== undefined;

      for (;;) {
        exchanged ??= await ensureAccessToken();

        if (cancelled) {
          return;
        }

        const adopted = exchanged;

        if (adopted === undefined) {
          if (triedUrlCredential) {
            stripAccessTokenFromUrl();
            stripSignInTicketFromUrl();
          }

          settle(hadTicket ? "expired" : "anonymous");

          return;
        }

        const outcome = await probe(adopted);

        if (cancelled) {
          return;
        }

        if (outcome === true) {
          storeAccessToken(adopted);
          stripAccessTokenFromUrl();
          stripSignInTicketFromUrl();
          settle("authenticated");

          return;
        }

        if (outcome === false) {
          // Drop only the token the server refused. A concurrent check can
          // already have stored the token it exchanged.
          if (readAccessToken() === adopted) {
            forgetAccessToken();
          }

          if (readAccessTokenFromUrl() === adopted) {
            stripAccessTokenFromUrl();
          }

          const hasUnusedUrlCredential =
            readSignInTicketFromUrl() !== undefined ||
            readAccessTokenFromUrl() !== undefined;

          if (!triedUrlCredential && hasUnusedUrlCredential) {
            triedUrlCredential = true;
            exchanged = undefined;
            continue;
          }

          stripAccessTokenFromUrl();
          stripSignInTicketFromUrl();
          settle("expired");

          return;
        }

        attempts += 1;

        if (attempts >= MAX_ATTEMPTS) {
          settle("unreachable");

          return;
        }

        timer = setTimeout(() => {
          void run();
        }, CHECK_INTERVAL_MS);

        return;
      }
    };

    void run();

    return () => {
      cancelled = true;

      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, [attempt]);

  /**
   * Take the credential out of a pasted Sign-in Link.
   *
   * A ticket has to be exchanged here, because nothing else can tell a spent link
   * from a working one. A token that came with the link is already the credential.
   *
   * @param event - The form submission.
   */
  const acceptPastedLink = async (
    event: SyntheticEvent<HTMLFormElement>
  ): Promise<void> => {
    event.preventDefault();

    const credential = readPastedCredential(pasted);

    if (credential === undefined) {
      setRefused(true);

      return;
    }

    setPasting(true);
    setRefused(false);

    try {
      let { token } = credential;

      if (token === undefined && credential.ticket !== undefined) {
        token = await redeemSignInTicket(credential.ticket);
      }

      if (token === undefined) {
        setRefused(true);

        return;
      }

      storeAccessToken(token);
      setPasted("");
      setStatus("checking");
      setAttempt((count) => count + 1);
    } finally {
      setPasting(false);
    }
  };

  if (status === "authenticated") {
    return children;
  }

  const text = {
    anonymous: {
      hint: t("signIn.requiredHint"),
      title: t("signIn.requiredTitle"),
    },
    checking: { hint: t("signIn.checking"), title: undefined },
    expired: { hint: t("signIn.expiredHint"), title: t("signIn.expiredTitle") },
    unreachable: {
      hint: t("signIn.unreachableHint"),
      title: t("signIn.unreachableTitle"),
    },
  }[status];

  return (
    <div className="grid min-h-dvh place-items-center bg-background px-6 text-center text-foreground">
      <div className="flex w-full max-w-md flex-col items-center gap-2">
        {text.title === undefined ? null : (
          <p className="text-sm font-medium">{text.title}</p>
        )}
        <p className="text-sm text-muted-foreground">{text.hint}</p>
        {status === "checking" ? null : (
          <form
            className="flex w-full flex-col gap-1 pt-2"
            onSubmit={acceptPastedLink}
          >
            <div className="flex gap-2">
              <Input
                aria-label={t("signIn.linkLabel")}
                autoComplete="off"
                onChange={(event) => {
                  setPasted(event.target.value);
                  setRefused(false);
                }}
                placeholder={t("signIn.linkPlaceholder")}
                spellCheck={false}
                value={pasted}
              />
              <Button disabled={pasting} type="submit">
                {t("signIn.linkSubmit")}
              </Button>
            </div>
            {refused ? (
              <p className="text-start text-xs text-destructive">
                {t("signIn.linkRefused")}
              </p>
            ) : null}
          </form>
        )}
      </div>
    </div>
  );
};
