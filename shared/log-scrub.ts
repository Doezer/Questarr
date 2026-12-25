/**
 * PII scrubbing for log content, shared between the client (manual "Send Logs" flow)
 * and the server (automatic error-telemetry flow).
 *
 * Patterns cover what shows up in Questarr's log fields:
 *  - Email addresses   (e.g. auth logs, Steam import errors)
 *  - IPv4/IPv6         (e.g. express access logs, socket connections)
 *  - UUIDs             (e.g. socket IDs formatted as UUIDs, download hashes)
 *  - JWT tokens        (defensive — tokens should never be logged)
 *  - OS home-dir paths (e.g. /home/alice/… or C:\Users\alice\…)
 *  - Secret-shaped text (indexer/downloader API keys, tokens, passwords, Bearer
 *    headers, webhook URLs — see `redactSecretText` below)
 *
 * Server-side, structured log fields are already redacted at write time by
 * `server/security.ts`'s pino formatter (`redactSecrets`), so `server.log`
 * should never contain a raw secret in the first place. `redactSecretText` is
 * defined here (rather than only in `server/security.ts`) so this module's
 * `scrubPii`/`scrubLogLines` — used by both the client's manual "Send Logs"
 * flow and the server's automatic error-telemetry flow — apply the exact same
 * secret redaction as a second layer before log content ever leaves the
 * instance, in case a secret slips into a log line some other way (e.g. a raw
 * response body or an un-redacted string field).
 */

// ── Secret-shaped text ────────────────────────────────────────────────────────

/**
 * Redact common secret-shaped substrings (api_key=..., Bearer <token>, etc.)
 * out of a plain string before it reaches a log sink or leaves the instance.
 */
export function redactSecretText(value: string): string {
  return (
    value
      // A value quoted with escaped quotes (`password: \"x\"`) lives inside a JSON string
      // in an NDJSON line: swallow the whole escaped value, quotes included, so the
      // enclosing string keeps balanced quotes and the line stays valid JSON.
      .replace(ESCAPED_QUOTE_SECRET_RE, "$1[redacted]")
      // Same idea for a stringified JSON body inside a message (`{\"password\":\"x\"}`):
      // the key is escaped-quoted too. Keep the escapes so the line stays valid JSON.
      .replace(
        ESCAPED_KEY_SECRET_RE,
        (_match, quote: string, key: string, separator: string) =>
          `${quote}${key}${quote}${separator}\\"[redacted]\\"`
      )
      .replace(SECRET_FIELD_RE, (_match, quote: string, key: string, separator: string) =>
        // A quoted key means the text is JSON/JS-object shaped (e.g. an NDJSON log
        // line): keep it valid by replacing only the value. Plain `key=value` text
        // collapses to the compact `key=[redacted]` form.
        quote ? `${quote}${key}${quote}${separator}"[redacted]"` : `${key}=[redacted]`
      )
      .replace(UNTERMINATED_SECRET_RE, "$1[redacted]")
      // The /i flag already folds case, so an explicit A-Z range here would
      // duplicate a-z -- SonarCloud flags that as a redundant character class.
      .replace(/(Bearer\s+)[a-z0-9._~+/=-]+/gi, "$1[redacted]")
      .replace(
        /https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/[^\s"'<>]+/gi,
        "[redacted-discord-webhook]"
      )
  );
}

const SECRET_KEY = String.raw`(?:apikey|api[_-]?key|token|password|secret)`;

/**
 * A value wrapped in escaped quotes (`\"x\"`), as it appears inside a JSON string. Inside the
 * value a backslash pair is one escaped backslash and `\\\"` is an escaped quote, so neither ends
 * the value; a lone `\"` does. `@@` is the backreference to the opening quote.
 */
const escapedValue = (group: number): string =>
  String.raw`\\(["'])(?:\\\\\\@@|\\\\|(?!@@)[^"\\])*(?:\\@@)?`.replaceAll("@@", `\\${group}`);

const ESCAPED_QUOTE_SECRET_RE = new RegExp(
  String.raw`(\b${SECRET_KEY}\b\s*[:=]\s*)${escapedValue(2)}`,
  "gi"
);

/** Same, with the key escaped-quoted too (`{\"password\":\"x\"}` inside a message). */
const ESCAPED_KEY_SECRET_RE = new RegExp(
  String.raw`(\\["'])\b(${SECRET_KEY})\b\1(\s*[:=]\s*)(?:${escapedValue(4)}|[^"',\s&}\\]+)`,
  "gi"
);

/** A quoted value that never closes (`password="hunter2`): redact up to the next quote. */
const UNTERMINATED_SECRET_RE = new RegExp(
  String.raw`(\b${SECRET_KEY}\b\s*[:=]\s*)(["'])(?:\\.|(?!\2|"\s*[,}\]])[^\\])+`,
  "gi"
);

/**
 * `key: value` / `key=value` pairs whose key names a secret. Groups: the optional
 * quote wrapping the key, the key, and the separator. The value is a quoted
 * string or a bare run of non-delimiter characters.
 */
const SECRET_FIELD_RE =
  /(["']?)\b(apikey|api[_-]?key|token|password|secret)\1(\s*[:=]\s*)(?:(["'])(?:\\.|(?!\4)[^\\])*\4|[^"',\s&}]+)/gi;

// ── PII patterns ──────────────────────────────────────────────────────────────

/** IPv4 candidates are validated after matching to keep the regex maintainable */
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

/** IPv6 candidates are validated after matching to avoid an overly complex regex */
const IPV6_RE = /(?<![A-Fa-f0-9:])[A-Fa-f0-9:]{2,}(?![A-Fa-f0-9:])/g;

/** IPv4-mapped IPv6 (`::ffff:192.168.1.5`, what `req.ip` gives on a dual-stack listener) */
const IPV4_MAPPED_RE = /(?<![a-f0-9:])::ffff:((?:\d{1,3}\.){3}\d{1,3})(?![\d.])/gi;

/** RFC-4122 UUID */
const UUID_RE = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;

/** JWT (three base64url segments starting with eyJ…) */
const JWT_RE = /eyJ[A-Za-z0-9+/=_-]+\.eyJ[A-Za-z0-9+/=_-]+\.[A-Za-z0-9+/=_-]+/g;

/**
 * Unix home dir:   /home/alice/… or /Users/alice/…
 * Windows home dir: C:\Users\alice\… (backslash or forward slash)
 */
const HOME_PATH_RE = /(?:\/(?:home|Users)|[A-Za-z]:[\\/][Uu]sers)[\\/]([^\\/\s"',:}]{1,64})/g;
const WINDOWS_USERS_SEGMENT = String.raw`\Users`;

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Replace PII in a single log string (raw NDJSON line or plain text).
 * Each regex is applied independently so replacements don't interfere.
 */
export function scrubPii(text: string): string {
  return redactSecretText(
    scrubUsernames(scrubEmailAddresses(stripLibraryDetails(text)))
      .replace(JWT_RE, "[jwt]") // before email — JWTs contain dots
      .replace(IPV4_MAPPED_RE, (match, v4: string) =>
        isIpv4(v4) ? `[ip:${classifyIpv4(v4)}]` : match
      )
      .replace(IPV6_RE, (match) => (isIpv6(match) ? `[ip:${classifyIpv6(match)}]` : match))
      .replace(IPV4_RE, (match) => (isIpv4(match) ? `[ip:${classifyIpv4(match)}]` : match))
      .replace(UUID_RE, "[uuid]")
      .replace(HOME_PATH_RE, (_match, _username: string) => {
        const prefix = _match.startsWith("/")
          ? "/home"
          : _match.substring(0, 2) + WINDOWS_USERS_SEGMENT;
        const sep = _match.includes("\\") ? "\\" : "/";
        return `${prefix}${sep}[user]`;
      })
  );
}

/**
 * Identity fields: the submitted login name (`Failed login attempt`), downloader / indexer
 * account names. Not secrets for the server's own log, but personal data once a log leaves the
 * instance. Handles JSON (`"username":"x"`), escaped JSON inside a message
 * (`{\\"username\\":\\"x\\"}`) and plain `username=x` / `username: x` text.
 */
const USERNAME_KEY = String.raw`(?:user[_-]?name|login|account[_-]?name)`;
const USERNAME_ESCAPED_RE = new RegExp(
  String.raw`(\\["'])(${USERNAME_KEY})\1(\s*[:=]\s*)${escapedValue(4)}`,
  "gi"
);
/** Unquoted key, escaped-quoted value (`username=\\"bob smith\\"` inside a message). */
const USERNAME_ESCAPED_VALUE_RE = new RegExp(
  String.raw`(\b${USERNAME_KEY}\b\s*[:=]\s*)${escapedValue(2)}`,
  "gi"
);
/**
 * Bare (unquoted) username values. Inside a JSON log line a backslash followed by `n`, `r` or
 * `t` is an encoded line break or tab, which ends the value; in plain text (`ACME\nancy`) it is
 * part of the name. An apostrophe is allowed inside a value (`O'Connor`) but not as its first
 * character, where it would open a quoted value.
 */
function usernameFieldRe(jsonLine: boolean): RegExp {
  const lone = jsonLine ? String.raw`\\(?![nrt"'])` : String.raw`\\(?!["'])`;
  return new RegExp(
    String.raw`(["']?)\b(${USERNAME_KEY})\1(\s*[:=]\s*)(?:(["'])(?:\\.|(?!\4)[^\\])*\4|(?!(?<=:\s*)[{[])(?:[^"',\s&}{\\]|\\\\|${lone})(?:[^"\s,&}{\\]|\\\\|${lone})*)`,
    "gi"
  );
}
const USERNAME_FIELD_RE = usernameFieldRe(false);
const USERNAME_FIELD_JSON_RE = usernameFieldRe(true);
const JSON_LINE_RE = /^\s*\{.*\}\s*$/;

function maskUsernameField(line: string, jsonLine: boolean): string {
  return line.replace(
    jsonLine ? USERNAME_FIELD_JSON_RE : USERNAME_FIELD_RE,
    (_m, quote: string, key: string, sep: string) =>
      quote ? `${quote}${key}${quote}${sep}"[user]"` : `${key}=[user]`
  );
}

function scrubUsernames(text: string): string {
  return text
    .replace(
      USERNAME_ESCAPED_RE,
      (_m, quote: string, key: string, sep: string) => `${quote}${key}${quote}${sep}\\"[user]\\"`
    )
    .replace(USERNAME_ESCAPED_VALUE_RE, (_m, prefix: string) => `${prefix}\\"[user]\\"`)
    .split("\n")
    .map((line) => maskUsernameField(line, JSON_LINE_RE.test(line)))
    .join("\n");
}

function scrubEmailAddresses(text: string): string {
  let result = "";
  let cursor = 0;

  while (cursor < text.length) {
    const atIndex = text.indexOf("@", cursor);
    if (atIndex === -1) {
      result += text.slice(cursor);
      break;
    }

    let start = atIndex - 1;
    while (start >= cursor && isEmailLocalChar(text[start])) {
      start--;
    }

    let end = atIndex + 1;
    while (end < text.length && isEmailDomainChar(text[end])) {
      end++;
    }

    const candidate = text.slice(start + 1, end);
    if (isLikelyEmail(candidate)) {
      result += text.slice(cursor, start + 1);
      result += "[email]";
      cursor = end;
      continue;
    }

    result += text.slice(cursor, atIndex + 1);
    cursor = atIndex + 1;
  }

  return result;
}

function isEmailLocalChar(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9._%+-]/.test(char);
}

function isEmailDomainChar(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9.-]/.test(char);
}

function isLikelyEmail(candidate: string): boolean {
  const atIndex = candidate.indexOf("@");
  if (atIndex <= 0 || atIndex !== candidate.lastIndexOf("@")) return false;

  const domain = candidate.slice(atIndex + 1);
  if (!domain || domain.startsWith(".") || domain.endsWith(".")) return false;

  const labels = domain.split(".");
  if (labels.length < 2) return false;

  return labels.every(
    (label) =>
      label.length > 0 &&
      !label.startsWith("-") &&
      !label.endsWith("-") &&
      /^[A-Za-z0-9-]+$/.test(label)
  );
}

/**
 * Playnite sync logs list the games it left alone (`leftOut`: titles and reasons). That is the
 * person's own library activity, useful in the local log but not something to send to support,
 * so the field is dropped from any line that carries it. A line that is not JSON keeps its
 * other text and loses the list.
 */
const LEFT_OUT_KEY = '"leftOut"';
const LEFT_OUT_TRUNCATED_KEY = "leftOutTruncated";

/** Removes the fields at any depth, so a line that nests them is cleaned too. */
function dropLeftOut(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropLeftOut);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (key === "leftOut" || key === LEFT_OUT_TRUNCATED_KEY) continue;
      out[key] = dropLeftOut(inner);
    }
    return out;
  }
  return value;
}

export function stripLibraryDetails(text: string): string {
  if (!text.includes(LEFT_OUT_KEY)) return text;
  return text
    .split("\n")
    .map((line) => {
      if (!line.includes(LEFT_OUT_KEY)) return line;
      try {
        const parsed: unknown = JSON.parse(line);
        if (parsed && typeof parsed === "object") return JSON.stringify(dropLeftOut(parsed));
      } catch {
        // Not a JSON line: cut from the key to the end of the line below.
      }
      // A title can hold "]" or ",", so no closing bracket is trusted: everything after the key
      // goes, and the count field with it.
      return line
        .replace(/"leftOut"\s*:.*$/, '"leftOut":"[removed]"')
        .replace(/"leftOutTruncated"\s*:\s*\d+,?/g, "");
    })
    .join("\n");
}

/**
 * Scrub all lines and join them back into a newline-delimited string.
 */
export function scrubLogLines(lines: string[]): string {
  return lines.map(scrubPii).join("\n");
}

function isIpv4(value: string): boolean {
  const octets = value.split(".");
  return (
    octets.length === 4 &&
    octets.every((octet) => {
      if (!/^\d{1,3}$/.test(octet)) return false;
      const parsed = Number(octet);
      return parsed >= 0 && parsed <= 255;
    })
  );
}

function isIpv6(value: string): boolean {
  if (!value.includes(":")) return false;

  const compressedGroups = value.split("::");
  if (compressedGroups.length > 2) return false;

  const groups = value.split(":");
  if (groups.length < 3 || groups.length > 8) return false;
  if (compressedGroups.length === 1 && groups.length !== 8) return false;

  return groups.every((group) => group === "" || /^[0-9a-fA-F]{1,4}$/.test(group));
}

export type IpClass = "loopback" | "lan" | "public";

/** Loopback, private (RFC 1918), link-local, CGNAT and unspecified ranges are not public. */
function classifyIpv4(value: string): IpClass {
  const [a = 0, b = 0] = value.split(".").map(Number);
  if (a === 127) return "loopback";
  if (
    a === 0 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  ) {
    return "lan";
  }
  return "public";
}

function classifyIpv6(value: string): IpClass {
  const groups = expandIpv6(value);
  if (!groups) return "public";
  const [first = 0] = groups;
  const isZeroPrefix = groups.slice(0, 7).every((group) => group === 0);
  if (isZeroPrefix && groups[7] === 1) return "loopback";
  if (isZeroPrefix && groups[7] === 0) return "lan"; // unspecified address
  if ((first & 0xfe00) === 0xfc00) return "lan"; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return "lan"; // fe80::/10 link-local
  return "public";
}

/** Expands a validated IPv6 address (compressed or not) into its 8 numeric groups. */
function expandIpv6(value: string): number[] | null {
  const [head = "", tail, extra] = value.split("::");
  if (extra !== undefined) return null;
  const toGroups = (part: string) =>
    part === "" ? [] : part.split(":").map((g) => parseInt(g, 16));
  const headGroups = toGroups(head);
  const tailGroups = tail === undefined ? [] : toGroups(tail);
  const missing = 8 - headGroups.length - tailGroups.length;
  if (tail === undefined ? missing !== 0 : missing < 0) return null;
  const groups = [
    ...headGroups,
    ...new Array<number>(tail === undefined ? 0 : missing).fill(0),
    ...tailGroups,
  ];
  return groups.length === 8 && groups.every((g) => Number.isInteger(g)) ? groups : null;
}
