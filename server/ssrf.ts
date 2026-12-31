import dns from "dns/promises";
import { isIP, type LookupFunction } from "net";
import {
  Agent,
  FormData as UndiciFormData,
  fetch as undiciFetch,
  type RequestInit as UndiciRequestInit,
} from "undici";

const DEFAULT_SAFE_FETCH_TIMEOUT_MS = 30000;
const DEFAULT_SAFE_FETCH_MAX_REDIRECTS = 5;

type SafeFetchOptions = RequestInit & {
  allowPrivate?: boolean;
  timeoutMs?: number;
  maxRedirects?: number;
  // Reject the initial URL and every redirect hop that isn't HTTPS. Set this
  // whenever the request carries a credential (a password, an API key) that
  // must never travel -- or be replayed by a redirect -- over plaintext.
  requireHttps?: boolean;
  // Reject the initial URL and every redirect hop that isn't HTTPS, like requireHttps, but for
  // a public resource that carries no credential: a redirect to another HTTPS origin (a CDN)
  // is fine.
  httpsOnly?: boolean;
  // Reject any redirect to a different origin. For credential-bearing requests that
  // are allowed over plain HTTP (an explicit "Allow insecure LAN" opt-in), where
  // requireHttps can't be used.
  pinOrigin?: boolean;
};

interface SafeFetchTarget {
  address: string;
  /** Every address that passed validation, first one first. */
  addresses: { address: string; family: number }[];
  family: number;
  hostname: string;
  isHttps: boolean;
}

export function normalizeHostname(hostname: string): string {
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

/** Resolves a hostname after verifying that every returned address is permitted. */
export async function resolveSafeAddress(
  hostname: string,
  allowPrivate = true
): Promise<{ address: string; family: 4 | 6 }> {
  const normalizedHostname = normalizeHostname(hostname);
  const ipVersion = isIP(normalizedHostname);

  if (ipVersion !== 0) {
    if (!isSafeIp(normalizedHostname, allowPrivate)) {
      throw new Error("Invalid or unsafe URL");
    }
    return { address: normalizedHostname, family: ipVersion as 4 | 6 };
  }

  try {
    const addresses = await dns.lookup(normalizedHostname, { all: true });
    if (!addresses || addresses.length === 0) {
      throw new Error("Invalid or unsafe URL");
    }
    for (const { address } of addresses) {
      if (!isSafeIp(address, allowPrivate)) {
        throw new Error("Invalid or unsafe URL");
      }
    }
    const [first] = addresses;
    if (!first) {
      throw new Error("Invalid or unsafe URL");
    }
    return {
      address: first.address,
      family: first.family as 4 | 6,
    };
  } catch (error) {
    if (error instanceof Error && error.message === "Invalid or unsafe URL") {
      throw error;
    }
    throw new Error(`Failed to resolve hostname: ${normalizedHostname}`, { cause: error });
  }
}

function buildFetchSignal(
  signal: AbortSignal | null | undefined,
  timeoutMs: number | undefined
): AbortSignal | undefined {
  if (timeoutMs === undefined || timeoutMs <= 0) {
    return signal ?? undefined;
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!signal) {
    return timeoutSignal;
  }

  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([signal, timeoutSignal]);
  }

  return signal;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function getRedirectOptions(
  fetchOptions: RequestInit,
  status: number,
  previousUrl: URL,
  nextUrl: URL,
  keepCredentials = false
): RequestInit {
  const method = (fetchOptions.method || "GET").toUpperCase();
  // Per RFC 9110 / the Fetch spec: 301/302 only rewrite POST to GET (a PUT,
  // PATCH, or DELETE keeps its method and body on those statuses), while 303
  // rewrites anything that isn't already GET or HEAD — a 303 to a HEAD
  // request stays HEAD, it doesn't start pulling a response body.
  const shouldSwitchToGet =
    ((status === 301 || status === 302) && method === "POST") ||
    (status === 303 && method !== "GET" && method !== "HEAD");

  const headers = new Headers(fetchOptions.headers ?? {});

  // Match native fetch/undici's cross-origin redirect behavior: never replay
  // credentials against a different origin. Our custom redirect loop below
  // (needed to re-validate each hop against SSRF) bypasses that built-in
  // protection unless we replicate it here — otherwise a malicious or
  // compromised downloader daemon could redirect a request to an
  // attacker-controlled host and walk off with the configured Basic-auth
  // credentials or session cookie.
  if (previousUrl.origin !== nextUrl.origin && !keepCredentials) {
    headers.delete("authorization");
    headers.delete("cookie");
    headers.delete("proxy-authorization");
  }

  if (!shouldSwitchToGet) {
    return { ...fetchOptions, headers };
  }

  headers.delete("content-length");
  headers.delete("content-type");

  const { body: _body, ...rest } = fetchOptions;
  return {
    ...rest,
    method: "GET",
    headers,
  };
}

/** Resolves and validates the network target used for one safe-fetch request. */
async function resolveSafeFetchTarget(url: URL, allowPrivate = true): Promise<SafeFetchTarget> {
  const hostname = normalizeHostname(url.hostname);
  const isHttps = url.protocol === "https:";
  const ipVersion = isIP(hostname);

  if (ipVersion !== 0) {
    if (!isSafeIp(hostname, allowPrivate)) {
      throw new Error("Invalid or unsafe URL");
    }

    return {
      address: hostname,
      addresses: [{ address: hostname, family: ipVersion }],
      family: ipVersion,
      hostname,
      isHttps,
    };
  }

  try {
    const addresses = await dns.lookup(hostname, { all: true });

    if (!addresses || addresses.length === 0) {
      throw new Error("Invalid or unsafe URL");
    }

    for (const { address } of addresses) {
      if (!isSafeIp(address, allowPrivate)) {
        throw new Error("Invalid or unsafe URL");
      }
    }

    const [first] = addresses;
    if (!first) {
      throw new Error("Invalid or unsafe URL");
    }

    return {
      address: first.address,
      addresses: addresses.map(({ address, family }) => ({ address, family })),
      family: first.family,
      hostname,
      isHttps,
    };
  } catch (error) {
    if (error instanceof Error && error.message === "Invalid or unsafe URL") {
      throw error;
    }
    throw new Error(`Failed to resolve hostname: ${hostname}`, { cause: error });
  }
}

/**
 * undici's own fetch doesn't recognise Node's global FormData (it would send the literal
 * "[object FormData]" as text/plain), so rebuild one as undici's FormData and let undici
 * encode the multipart body and its content-type itself.
 */
function normalizeRequestBody(fetchOptions: RequestInit): RequestInit {
  const { body } = fetchOptions;
  if (!(body instanceof FormData)) {
    return fetchOptions;
  }
  const form = new UndiciFormData();
  for (const [name, value] of body.entries()) {
    if (typeof value === "string") {
      form.append(name, value);
    } else {
      form.append(name, value, value.name);
    }
  }
  return { ...fetchOptions, body: form as unknown as BodyInit };
}

async function fetchValidatedOnce(
  url: URL,
  fetchOptions: RequestInit,
  allowPrivate = true
): Promise<Response> {
  const target = await resolveSafeFetchTarget(url, allowPrivate);

  // Both schemes are pinned: the global fetch would resolve the hostname a second time when it
  // connects, so a DNS answer that changed after the check above could send the connection to
  // an address that was never validated. For HTTPS only the connect address is replaced; the
  // TLS server name and certificate verification still use the requested hostname.
  //
  // Pin the TCP connection to the already-validated address instead of rewriting the
  // URL/Host to the IP: Node's fetch silently ignores an explicitly-set Host header, so
  // rewriting the URL was actually sending the resolved IP as Host to the upstream server
  // (breaking name-based virtual hosting, e.g. Docker service names). A custom dns lookup
  // on the dispatcher keeps the original hostname on the wire while still preventing
  // DNS-rebinding, since the connection only ever goes to the address we already checked.
  const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
    // net.connect asks for every address (all: true) when happy-eyeballs is on, and for a
    // single one otherwise; the callback signature differs between the two.
    if (options.all) {
      // Hand out every validated address so the connector can still fall back to another
      // one (e.g. IPv6 then IPv4) without resolving the hostname a second time.
      callback(null, target.addresses);
    } else {
      (callback as unknown as (err: null, address: string, family: number) => void)(
        null,
        target.address,
        target.family
      );
    }
  };
  // The agent is single-use (one per validated hop), so never keep its connection alive:
  // pipelining: 0 closes the socket once the response is done instead of leaving it idle
  // until the keep-alive timeout, which would pile up on a busy instance. HTTP/2 is off
  // because an h2 session would not be closed that way.
  const agent = new Agent({ pipelining: 0, allowH2: false, connect: { lookup: pinnedLookup } });

  return undiciFetch(url.toString(), {
    ...normalizeRequestBody(fetchOptions),
    dispatcher: agent,
  } as UndiciRequestInit) as unknown as Response;
}

/**
 * Validates if a URL is safe to connect to, preventing SSRF attacks against
 * cloud metadata services and other sensitive internal endpoints.
 *
 * Always blocks (regardless of allowPrivate):
 * - 169.254.0.0/16 (IPv4 Link-Local / Cloud Metadata)
 * - fe80::/10 (IPv6 Link-Local)
 * - fd00:ec2::254 (AWS IPv6 Metadata)
 * - ::ffff:169.254.0.0/16 (IPv4-mapped IPv6 Metadata)
 * - 0.0.0.0/8 (Broadcast)
 *
 * Allowed by default (for self-hosted projects):
 * - Private networks (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)
 * - Loopback (127.0.0.0/8, ::1)
 */
export async function isSafeUrl(
  urlStr: string,
  options: { allowPrivate?: boolean } = { allowPrivate: true }
): Promise<boolean> {
  // Magnet links are not HTTP(S) URLs and do not cause any server-side network connection.
  // They are passed directly to the download client, so they pose no SSRF risk.
  if (urlStr.startsWith("magnet:")) {
    return true;
  }

  let url: URL;
  try {
    // Ensure protocol is http or https
    if (!urlStr.startsWith("http://") && !urlStr.startsWith("https://")) {
      // If no protocol, it might be added later by the client, but for validation we assume http to parse
      urlStr = "http://" + urlStr;
    }

    url = new URL(urlStr);
  } catch {
    return false;
  }

  let hostname = url.hostname;

  // Handle IPv6 brackets in hostname (e.g. [::1]) which URL.hostname might preserve
  // but isIP and dns.lookup don't always handle correctly.
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    hostname = hostname.slice(1, -1);
  }

  // Check if hostname is an IP
  const ipVersion = isIP(hostname);
  if (ipVersion !== 0) {
    return isSafeIp(hostname, options.allowPrivate);
  }

  // Resolve hostname
  try {
    const addresses = await dns.lookup(hostname, { all: true });
    if (!addresses || addresses.length === 0) {
      return false;
    }
    // Check all resolved addresses to prevent DNS rebinding attacks
    for (const { address } of addresses) {
      if (!isSafeIp(address, options.allowPrivate)) {
        return false;
      }
    }
    return true;
  } catch {
    // DNS resolution failed — hostname is unresolvable from this context (e.g. a
    // Docker service name only visible inside the container network). There is no
    // SSRF risk because we cannot reach a host we cannot resolve; allow it so
    // Docker / LAN aliases work in self-hosted deployments.
    return true;
  }
}

/**
 * Says why a URL that isSafeUrl() rejected was rejected, so a form can show the user
 * something to act on instead of a bare "Invalid or unsafe URL".
 */
export function describeUnsafeUrl(urlStr: string): string {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(urlStr)?.[1]?.toLowerCase();
  if (scheme && scheme !== "http" && scheme !== "https") {
    return "only http:// and https:// URLs are supported";
  }
  try {
    new URL(scheme ? urlStr : `http://${urlStr}`);
  } catch {
    return "the URL is not valid (check the host and port)";
  }
  return "the address is blocked (link-local, cloud metadata and unspecified addresses are never allowed)";
}

/**
 * Checks if an IP address is safe to connect to.
 *
 * Always blocks (regardless of allowPrivate):
 * - Link-Local (169.254.0.0/16, fe80::/10, etc.)
 * - Broadcast/Unspecified (0.0.0.0, ::)
 *
 * Allowed by default (allowPrivate=true for self-hosted projects):
 * - Private networks (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7)
 * - Loopback (127.0.0.0/8, ::1)
 */
export function isSafeIp(ip: string, allowPrivate = true): boolean {
  const normalizedIp = ip.toLowerCase();

  // Handle IPv4-mapped IPv6 addresses (::ffff:192.168.1.1 or ::ffff:a9fe:a9fe)
  if (normalizedIp.startsWith("::ffff:")) {
    const suffix = normalizedIp.substring(7);
    if (isIP(suffix) === 4) {
      return isSafeIp(suffix, allowPrivate);
    }
    // Handle hex version (e.g. ::ffff:a9fe:a9fe)
    if (suffix.includes(":")) {
      const parts = suffix.split(":");
      const [hi, lo] = parts;
      if (parts.length === 2 && hi !== undefined && lo !== undefined) {
        const v4parts = [
          parseInt(hi.substring(0, 2), 16),
          parseInt(hi.substring(2, 4), 16),
          parseInt(lo.substring(0, 2), 16),
          parseInt(lo.substring(2, 4), 16),
        ];
        if (!v4parts.some(isNaN)) {
          return isSafeIp(v4parts.join("."), allowPrivate);
        }
      }
    }
  }

  const lowerIp = ip.toLowerCase();

  // IPv4 Checks
  if (isIP(ip) === 4) {
    const [p0, p1] = ip.split(".").map(Number);

    // 169.254.0.0/16 (Link-Local / Metadata)
    if (p0 === 169 && p1 === 254) return false;

    // 0.0.0.0/8 (Broadcast)
    if (p0 === 0) return false;

    if (!allowPrivate) {
      // 127.0.0.0/8 (Loopback)
      if (p0 === 127) return false;

      // 10.0.0.0/8 (Private)
      if (p0 === 10) return false;

      // 172.16.0.0/12 (Private)
      if (p0 === 172 && p1 !== undefined && p1 >= 16 && p1 <= 31) return false;

      // 192.168.0.0/16 (Private)
      if (p0 === 192 && p1 === 168) return false;
    }

    return true;
  }

  // IPv6 Checks
  if (isIP(ip) === 6) {
    // fe80::/10 (Link-Local)
    if (
      lowerIp.startsWith("fe8") ||
      lowerIp.startsWith("fe9") ||
      lowerIp.startsWith("fea") ||
      lowerIp.startsWith("feb")
    )
      return false;

    // AWS IPv6 Metadata
    if (lowerIp === "fd00:ec2::254") return false;

    if (!allowPrivate) {
      // ::1 (Loopback)
      if (lowerIp === "::1" || lowerIp === "0:0:0:0:0:0:0:1") return false;

      // :: (Unspecified)
      if (lowerIp === "::" || lowerIp === "0:0:0:0:0:0:0:0") return false;

      // fc00::/7 (Unique Local)
      if (lowerIp.startsWith("fc") || lowerIp.startsWith("fd")) return false;
    }

    return true;
  }

  return false;
}

/**
 * True when the hostname is a literal IP address that is not publicly routable:
 * loopback, RFC1918 / ULA private space, or link-local. A DNS name is not
 * classified here and returns false — resolving it is the caller's business.
 */
export function isPrivateNetworkAddress(hostname: string): boolean {
  const normalizedHostname = normalizeHostname(hostname);
  if (isIP(normalizedHostname) === 0) {
    return false;
  }
  // isSafeIp(..., false) answers "is this address reachable from the public
  // internet", so its negation is exactly the private/loopback/link-local set.
  return !isSafeIp(normalizedHostname, false);
}

/**
 * Refuses a redirect that would hand a credential-bearing request to an unvalidated origin.
 *
 * A 307/308 redirect preserves the request body verbatim, so a credential-bearing request (the
 * NZBGet XML-RPC body, SABnzbd's addfile query string) redirected to a different -- but still
 * HTTPS -- origin would hand it to a host we never validated as the intended target.
 * requireHttps therefore also pins the redirect chain to the origin the caller actually asked
 * for. A scheme downgrade is reported by the protocol check at the top of the redirect loop
 * on the next iteration instead, so this only fires for a same-scheme (HTTPS) host/port change.
 * A same-host HTTP -> HTTPS upgrade (a reverse proxy forcing TLS) only improves the transport,
 * so pinOrigin lets it through; any other origin change is refused.
 *
 * @returns Whether the redirect is a same-host HTTP -> HTTPS upgrade
 * @throws If the redirect crosses to a different origin the options do not allow
 */
function assertRedirectOriginAllowed(
  currentUrl: URL,
  nextUrl: URL,
  { pinOrigin, requireHttps }: { pinOrigin: boolean; requireHttps: boolean }
): boolean {
  const isSameHostHttpsUpgrade =
    currentUrl.protocol === "http:" &&
    nextUrl.protocol === "https:" &&
    nextUrl.hostname === currentUrl.hostname;
  const pinsOrigin = pinOrigin && !isSameHostHttpsUpgrade;
  const pinsHttpsOrigin = requireHttps && nextUrl.protocol === "https:";
  if (nextUrl.origin !== currentUrl.origin && (pinsOrigin || pinsHttpsOrigin)) {
    throw new Error(
      `Refusing to redirect a credential-bearing request to a different origin: ${nextUrl.origin}`
    );
  }
  return isSameHostHttpsUpgrade;
}

function assertHttpsPolicy(url: URL, requireHttps: boolean, httpsOnly: boolean): void {
  if (url.protocol === "https:") return;
  if (requireHttps) {
    throw new Error(
      `Refusing to send a credential-bearing request over a non-HTTPS connection: ${url.origin}`
    );
  }
  if (httpsOnly) {
    throw new Error(`Refusing to fetch over a non-HTTPS connection: ${url.origin}`);
  }
}

/**
 * Fetches a URL while validating each request target against SSRF risks and DNS rebinding.
 *
 * Follows redirects when configured, validating every redirect target and applying redirect
 * method and header rules. When `requireHttps` is enabled, rejects the initial URL and every
 * redirect that does not use HTTPS.
 *
 * @param urlStr - The URL to fetch
 * @param options - Request, network-access, timeout, redirect, and HTTPS requirements
 * @returns The validated HTTP response
 * @throws If a target is unsafe, HTTPS is required but unavailable, or the redirect limit is exceeded
 */
export async function safeFetch(urlStr: string, options: SafeFetchOptions = {}): Promise<Response> {
  const {
    allowPrivate,
    maxRedirects = DEFAULT_SAFE_FETCH_MAX_REDIRECTS,
    pinOrigin = false,
    redirect = "follow",
    requireHttps = false,
    httpsOnly = false,
    signal,
    timeoutMs = DEFAULT_SAFE_FETCH_TIMEOUT_MS,
    ...fetchOptions
  } = options;

  let currentUrl = new URL(urlStr);
  const builtSignal = buildFetchSignal(signal, timeoutMs);
  let currentOptions: RequestInit = {
    ...fetchOptions,
    ...(builtSignal !== undefined ? { signal: builtSignal } : {}),
  };
  let redirectCount = 0;

  while (true) {
    // Checked on every hop, not just the first: a same-host redirect (301/302/303/307/308)
    // keeps credentials in the request (a query string, an XML-RPC body) and stays within
    // this loop rather than going through a fresh safeFetch call, so the initial check alone
    // wouldn't catch a compromised or MITM'd server redirecting to a plaintext endpoint.
    assertHttpsPolicy(currentUrl, requireHttps, httpsOnly);

    const response = await fetchValidatedOnce(
      currentUrl,
      {
        ...currentOptions,
        redirect: redirect === "follow" ? "manual" : redirect,
      },
      allowPrivate
    );

    if (redirect !== "follow" || !isRedirectStatus(response.status)) {
      return response;
    }

    const location = response.headers.get("location");
    if (!location) {
      return response;
    }

    if (redirectCount >= maxRedirects) {
      throw new Error(`Too many redirects (max ${maxRedirects})`);
    }

    const nextUrl = new URL(location, currentUrl);

    const isSameHostHttpsUpgrade = assertRedirectOriginAllowed(currentUrl, nextUrl, {
      pinOrigin,
      requireHttps,
    });

    // An allowed same-host HTTP -> HTTPS upgrade keeps its credentials: they already went
    // out in clear text to this very host, so replaying them over TLS exposes nothing new.
    currentOptions = getRedirectOptions(
      currentOptions,
      response.status,
      currentUrl,
      nextUrl,
      pinOrigin && isSameHostHttpsUpgrade
    );
    currentUrl = nextUrl;
    redirectCount++;
  }
}
