/** Error text that a restricted shell returns when the sandbox blocks a PTY. */
const PTY_UNAVAILABLE_MESSAGES = [
  "posix_openpt",
  "out of pty devices",
  "forkpty(3) failed",
];

/** True when the environment, not the terminal code, refused a PTY. */
export const isPtyUnavailable = (error: unknown): boolean =>
  error instanceof Error &&
  PTY_UNAVAILABLE_MESSAGES.some((message) => error.message.includes(message));
