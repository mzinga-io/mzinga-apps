/**
 * Sessions of users: where somebody is logged in, and how they got in. Also
 * bundled in the admin UI: keep it free of Node imports.
 */
export const SESSIONS_PATH = "/sessions";
/** On `req.context`: what came after the password, for the session that follows. */
export const STEP_CONTEXT = "mzingaSecondStepUsed";

/** How the person proved who they are. */
export type SessionMethod =
  | "password"
  | "external"
  /** Began before Mzinga kept sessions, or with a link for a new password. */
  | "unknown";
/** What came after the password. */
export type SessionStep = "app" | "email" | "recovery" | "setup";

export type SessionView = {
  id: string;
  user: { id: string; email?: string };
  method: SessionMethod;
  step?: SessionStep;
  startedAt: string;
  lastSeenAt: string;
  /** Without activity; each renewal of the login moves it. */
  endsAt: string | null;
  ip?: string;
  /** When it is another one than at the start. */
  lastIp?: string;
  device: string;
  isCurrent: boolean;
};
export type AssistantView = {
  id: string;
  user: { id: string; email?: string };
  name: string;
  level: string;
  startedAt: string;
  lastSeenAt: string | null;
};
export type SessionList = {
  sessions: SessionView[];
  total: number;
  page: number;
  pages: number;
  /** AI assistants that work with the account of a person. */
  assistants: AssistantView[];
};

const BROWSERS: [RegExp, string][] = [
  // The order matters: most of them also call themselves Chrome or Safari.
  [/\bEdgi?A?(?:OS)?\//, "Microsoft Edge"],
  [/\bOPR\/|\bOpera\b/, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\bFirefox\/|\bFxiOS\//, "Firefox"],
  [/\bChrome\/|\bCriOS\//, "Chrome"],
  [/\bSafari\//, "Safari"],
];
const SYSTEMS: [RegExp, string][] = [
  [/\biPhone\b/, "iPhone"],
  [/\biPad\b/, "iPad"],
  [/\bAndroid\b/, "Android"],
  [/\bWindows\b/, "Windows"],
  [/\bMac OS X\b|\bMacintosh\b/, "macOS"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bLinux\b/, "Linux"],
];

/** "Chrome on macOS"; for a program its own name. It is what the client says of itself. */
export const DeviceOf = (userAgent?: string): string => {
  const text = userAgent || "";
  const nameIn = (names: [RegExp, string][]) =>
    names.find(([pattern]) => pattern.test(text))?.[1];
  const browser = nameIn(BROWSERS);
  const system = nameIn(SYSTEMS);
  if (browser) {
    return system ? `${browser} on ${system}` : browser;
  }
  return (
    /^[\w.-]{1,40}(?:\/[\w.-]{1,20})?/.exec(text)?.[0] || "Unknown program"
  );
};
