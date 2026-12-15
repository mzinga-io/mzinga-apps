/**
 * Helpers that keep credentials out of log lines.
 */

/** Scheme, host and path only: no credentials, query string or fragment. */
export const SafeUrl = (url: string): string => {
  try {
    const { protocol, host, pathname } = new URL(url);
    // Without a host (for example "user:pass@host" with no "//") the
    // credentials end up in the path: don't echo anything.
    if (!host) return "<invalid url>";
    return `${protocol}//${host}${pathname}`;
  } catch {
    return "<invalid url>";
  }
};

/**
 * Keeps the user name and replaces the password with `***`, for connection
 * strings such as `amqp://user:password@host:5672/vhost`. Drops the query
 * string and fragment, which can carry credentials too.
 */
export const RedactUrlCredentials = (url: string): string => {
  try {
    const parsed = new URL(url);
    if (!parsed.host) return "<invalid url>";
    const user = parsed.username
      ? `${parsed.username}${parsed.password ? ":***" : ""}@`
      : parsed.password
        ? ":***@"
        : "";
    return `${parsed.protocol}//${user}${parsed.host}${parsed.pathname}`;
  } catch {
    return "<invalid url>";
  }
};
