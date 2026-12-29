import dns from "dns";
import https from "https";
import { BlockList, isIP } from "net";
import { Refusal } from "../Refusal";

/**
 * An assistant is known by an https address that describes it (OAuth Client ID
 * Metadata Document), so no administrator has to register it.
 */
export type AssistantClient = {
  clientId: string;
  name: string;
  redirectUris: string[];
};

export const MAX_ADDRESS = 2_000;
const MAX_NAME = 80;
const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 5_000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const NOT_PUBLIC = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as [string, number][]) {
  NOT_PUBLIC.addSubnet(address, prefix, "ipv4");
}
// Teredo, documentation and 6to4: they can hold any IPv4 address.
NOT_PUBLIC.addSubnet("2001::", 32, "ipv6");
NOT_PUBLIC.addSubnet("2001:db8::", 32, "ipv6");
NOT_PUBLIC.addSubnet("2002::", 16, "ipv6");
/** The only range of IPv6 with public addresses. */
const GLOBAL_IPV6 = new BlockList();
GLOBAL_IPV6.addSubnet("2000::", 3, "ipv6");

export const IsPublicAddress = (address: string): boolean => {
  const family = isIP(address);
  if (family === 4) {
    return !NOT_PUBLIC.check(address, "ipv4");
  }
  return (
    family === 6 &&
    GLOBAL_IPV6.check(address, "ipv6") &&
    !NOT_PUBLIC.check(address, "ipv6")
  );
};

const parse = (value: unknown): URL | null => {
  if (typeof value !== "string" || value.length > MAX_ADDRESS) {
    return null;
  }
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

/** https with a path, and written as it is: it is compared as a text. */
export const IsClientId = (value: unknown): value is string => {
  const url = parse(value);
  return Boolean(
    url &&
    url.href === value &&
    url.protocol === "https:" &&
    url.pathname !== "/" &&
    !url.port &&
    !url.username &&
    !url.password &&
    !url.hash &&
    !isIP(url.hostname.replace(/^\[|\]$/g, "")) &&
    url.hostname.includes("."),
  );
};

export const IsLoopback = (address: string): boolean => {
  const url = parse(address);
  return Boolean(url && url.protocol === "http:" && LOOPBACK.has(url.hostname));
};

/** https, or a program on the person's own computer. Never another scheme. */
export const IsRedirectUri = (value: unknown): value is string => {
  const url = parse(value);
  return Boolean(
    url &&
    !url.hash &&
    !url.username &&
    !url.password &&
    (url.protocol === "https:" || IsLoopback(value as string)),
  );
};

/**
 * The same text. Only the port of a program on the person's computer may
 * differ: it takes a free one each time (RFC 8252, section 7.3).
 */
export const IsAllowedRedirect = (
  client: AssistantClient,
  redirectUri: string,
): boolean =>
  client.redirectUris.some((allowed) => {
    if (allowed === redirectUri) {
      return true;
    }
    if (!IsLoopback(allowed) || !IsLoopback(redirectUri)) {
      return false;
    }
    const [a, b] = [new URL(allowed), new URL(redirectUri)];
    a.port = "";
    b.port = "";
    return a.href === b.href;
  });

type Lookup = (
  hostname: string,
  options: any,
  callback: (error: Error | null, address?: any, family?: number) => void,
) => void;

/**
 * Looks the name up and refuses it when any of its addresses is internal. The
 * connection then uses exactly these addresses, so the name can't change
 * its answer in between.
 */
export const PublicLookup =
  (resolve: typeof dns.lookup = dns.lookup): Lookup =>
  (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, found: any) => {
      const addresses = (found || []) as dns.LookupAddress[];
      if (error) {
        callback(error);
      } else if (
        !addresses.length ||
        !addresses.every(({ address }) => IsPublicAddress(address))
      ) {
        callback(new Error("Not a public address"));
      } else if (options?.all) {
        callback(null, addresses);
      } else {
        callback(null, addresses[0].address, addresses[0].family);
      }
    });
  };

export type ReadDocument = (address: string) => Promise<unknown>;

/** No redirects, no proxy, small and quick. */
const readDocument: ReadDocument = (address) =>
  new Promise((resolve, reject) => {
    const request = https.get(
      address,
      {
        headers: { Accept: "application/json" },
        lookup: PublicLookup() as any,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        agent: false,
      },
      (response) => {
        if (response.statusCode !== 200) {
          request.destroy();
          reject(new Error(`HTTP ${response.statusCode}`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            request.destroy(new Error("Too long"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on("error", reject);
  });

/** Without the characters that hide or turn around a text. */
const cleanName = (value: unknown): string =>
  typeof value === "string"
    ? value
        .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
        .trim()
        .slice(0, MAX_NAME)
    : "";

/** Every client can work without a secret of its own, or it can't be used. */
const isPublicClient = (doc: Record<string, unknown>): boolean => {
  const method = doc.token_endpoint_auth_method;
  const methods = doc.token_endpoint_auth_methods_supported;
  return (
    method === undefined ||
    method === "none" ||
    (Array.isArray(methods) && methods.includes("none"))
  );
};

export const ReadAssistantClient = async (
  clientId: string,
  read: ReadDocument = readDocument,
): Promise<AssistantClient> => {
  if (!IsClientId(clientId)) {
    throw new Refusal("This assistant doesn't say who it is in a way we know.");
  }
  let doc: Record<string, unknown>;
  try {
    doc = (await read(clientId)) as Record<string, unknown>;
  } catch {
    throw new Refusal(
      `The description of the assistant at ${new URL(clientId).hostname} can't be read. Try again later.`,
    );
  }
  const name = cleanName(doc?.client_name);
  const redirectUris = Array.isArray(doc?.redirect_uris)
    ? doc.redirect_uris.filter(IsRedirectUri)
    : [];
  if (
    doc?.client_id !== clientId ||
    !name ||
    !redirectUris.length ||
    !isPublicClient(doc)
  ) {
    throw new Refusal(
      `The description of the assistant at ${new URL(clientId).hostname} isn't valid.`,
    );
  }
  return { clientId, name, redirectUris };
};
