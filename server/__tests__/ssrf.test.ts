import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { isSafeUrl, safeFetch, resolveSafeAddress, describeUnsafeUrl } from "../ssrf";
import dns from "dns/promises";
import { Agent, FormData as UndiciFormData, fetch as undiciFetch } from "undici";
import type { LookupFunction } from "net";

// Mock dns module
vi.mock("dns/promises", () => ({
  default: {
    lookup: vi.fn(),
  },
}));

// Mock undici's fetch/Agent for the plain-HTTP path, which pins the TCP
// connection to a validated IP via a custom dns lookup instead of rewriting
// the request URL/Host (see server/ssrf.ts fetchValidatedOnce).
vi.mock("undici", async () => {
  const actual = await vi.importActual<typeof import("undici")>("undici");
  return {
    ...actual,
    fetch: vi.fn(),
    Agent: vi.fn(),
  };
});

type AgentOptions = { connect?: { lookup?: LookupFunction } };

function capturedLookup(): LookupFunction {
  const options = vi.mocked(Agent).mock.calls[0][0] as AgentOptions;
  const lookup = options.connect?.lookup;
  expect(lookup).toBeDefined();
  return lookup as LookupFunction;
}

// Queues a single resolved DNS lookup for the next safeFetch hop.
function mockDnsResolvesOnce(address = "1.2.3.4"): void {
  vi.mocked(dns.lookup).mockResolvedValueOnce([{ address, family: 4 }]);
}

describe("isSafeUrl Security Check", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should allow private IPs by default (self-hosted posture)", async () => {
    // Mock DNS lookup for google.com to return a safe IP
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "142.250.185.46", family: 4 },
    ]);
    expect(await isSafeUrl("http://google.com")).toBe(true);

    // Private IPs are allowed by default
    expect(await isSafeUrl("http://127.0.0.1")).toBe(true);
    expect(await isSafeUrl("http://192.168.1.1")).toBe(true);
    expect(await isSafeUrl("http://10.0.0.1")).toBe(true);

    // Mock DNS lookup for localhost
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "127.0.0.1", family: 4 },
    ]);
    expect(await isSafeUrl("http://localhost")).toBe(true);

    expect(await isSafeUrl("http://[::1]")).toBe(true); // Localhost IPv6
  });

  it("should allow private IPs when allowPrivate is true", async () => {
    expect(await isSafeUrl("http://127.0.0.1", { allowPrivate: true })).toBe(true);
    expect(await isSafeUrl("http://192.168.1.1", { allowPrivate: true })).toBe(true);
    expect(await isSafeUrl("http://10.0.0.1", { allowPrivate: true })).toBe(true);
    expect(await isSafeUrl("http://[::1]", { allowPrivate: true })).toBe(true);
  });

  it("should block IPv4 metadata service", async () => {
    const isSafe = await isSafeUrl("http://169.254.169.254/latest/meta-data/");
    expect(isSafe).toBe(false);
  });

  it("should block IPv6 metadata service", async () => {
    const isSafe = await isSafeUrl("http://[fd00:ec2::254]/");
    expect(isSafe).toBe(false);
  });

  it("should block IPv4-mapped IPv6 metadata service", async () => {
    const isSafe = await isSafeUrl("http://[::ffff:169.254.169.254]/latest/meta-data/");
    expect(isSafe).toBe(false);
  });

  it("should handle DNS lookup failure gracefully", async () => {
    const isSafe = await isSafeUrl("http://non-existent-domain-xyz-123.com");
    expect(isSafe).toBe(false);
  });

  it("should block hostnames that resolve to both safe and unsafe IPs (DNS Rebinding)", async () => {
    // Mock DNS lookup to return both a safe public IP and an unsafe loopback IP
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "142.250.185.46", family: 4 }, // safe
      { address: "127.0.0.1", family: 4 }, // unsafe if allowPrivate: false
    ]);

    expect(await isSafeUrl("http://rebinding-attack.com", { allowPrivate: false })).toBe(false);
  });

  it("should block hostnames that resolve to metadata service regardless of allowPrivate", async () => {
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "1.2.3.4", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ]);
    expect(await isSafeUrl("http://meta-attack.com")).toBe(false);
  });

  it("should reject hostnames that resolve to empty addresses array", async () => {
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce(
      []
    );
    expect(await isSafeUrl("http://empty-dns.com")).toBe(false);
  });

  it("should allow magnet links without DNS validation (no SSRF risk)", async () => {
    expect(
      await isSafeUrl("magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12&dn=Test+Game")
    ).toBe(true);
    expect(
      await isSafeUrl(
        "magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12&dn=Test+Game&tr=http://tracker.example.com/announce"
      )
    ).toBe(true);
    // DNS lookup should not be called for magnet links
    expect(dns.lookup).not.toHaveBeenCalled();
  });
});

describe("safeFetch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Mock global fetch
    global.fetch = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should use original hostname for HTTPS (SSL certificate compatibility)", async () => {
    // Mock DNS lookup to return a safe IP
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "142.250.185.46", family: 4 },
    ]);
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok"));

    await safeFetch("https://example.com/api");

    // For HTTPS, should use the original URL (not rewritten to IP)
    expect(undiciFetch).toHaveBeenCalledWith("https://example.com/api", expect.any(Object));
  });

  it("should pin the connection to the resolved IP while preserving the original Host", async () => {
    // Mock DNS lookup to return a safe IP
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "142.250.185.46", family: 4 },
    ]);
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);

    await safeFetch("http://example.com/api");

    // The request URL/hostname must stay untouched so the upstream server still
    // sees the real Host header — only the underlying TCP connection is pinned.
    expect(undiciFetch).toHaveBeenCalledWith(
      "http://example.com/api",
      expect.objectContaining({ dispatcher: expect.anything() })
    );

    // The dispatcher pins the connection to the DNS-validated IP via a custom
    // lookup, rather than rewriting the URL to the IP.
    const lookup = capturedLookup();
    const callback = vi.fn();
    lookup("example.com", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [{ address: "142.250.185.46", family: 4 }]);
  });

  it("pins HTTPS connections to the validated address and keeps the original URL", async () => {
    mockDnsResolvesOnce("142.250.185.46");
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);

    await safeFetch("https://example.com/api");

    expect(undiciFetch).toHaveBeenCalledWith(
      "https://example.com/api",
      expect.objectContaining({ dispatcher: expect.anything() })
    );
    const callback = vi.fn();
    capturedLookup()("example.com", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [{ address: "142.250.185.46", family: 4 }]);
  });

  it("keeps normal TLS certificate checks on the pinned HTTPS dispatcher", async () => {
    mockDnsResolvesOnce("142.250.185.46");
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);

    await safeFetch("https://example.com/api");

    // Only the lookup is customised: no rejectUnauthorized override and no servername
    // override, so the certificate is still verified against the requested hostname.
    const connect = (vi.mocked(Agent).mock.calls[0][0] as AgentOptions).connect as Record<
      string,
      unknown
    >;
    expect(Object.keys(connect)).toEqual(["lookup"]);
  });

  it("does not keep the single-use dispatcher's connection alive", async () => {
    mockDnsResolvesOnce("142.250.185.46");
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);

    await safeFetch("https://example.com/api");

    expect(vi.mocked(Agent).mock.calls[0][0]).toMatchObject({ pipelining: 0 });
  });

  it("does not re-resolve the hostname when connecting (DNS rebinding)", async () => {
    mockDnsResolvesOnce("142.250.185.46");
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);

    await safeFetch("https://example.com/api");

    // The hostname is resolved exactly once; a later DNS answer pointing somewhere else
    // cannot influence the connection because the lookup always returns the checked address.
    vi.mocked(dns.lookup).mockResolvedValue([{ address: "169.254.169.254", family: 4 }] as never);
    const callback = vi.fn();
    capturedLookup()("example.com", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [{ address: "142.250.185.46", family: 4 }]);
    expect(dns.lookup).toHaveBeenCalledTimes(1);
  });

  it("hands every validated address to the connector so it can fall back", async () => {
    vi.mocked(dns.lookup).mockResolvedValueOnce([
      { address: "2606:4700::1111", family: 6 },
      { address: "142.250.185.46", family: 4 },
    ] as never);
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);

    await safeFetch("https://example.com/api");

    const callback = vi.fn();
    capturedLookup()("example.com", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [
      { address: "2606:4700::1111", family: 6 },
      { address: "142.250.185.46", family: 4 },
    ]);
    expect(vi.mocked(Agent).mock.calls[0][0]).toMatchObject({ allowH2: false });
  });

  it("answers single-address lookups with the validated address", async () => {
    mockDnsResolvesOnce("142.250.185.46");
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);

    await safeFetch("https://example.com/api");

    const callback = vi.fn();
    capturedLookup()("example.com", {}, callback);
    expect(callback).toHaveBeenCalledWith(null, "142.250.185.46", 4);
  });

  it("pins every HTTPS redirect hop to its own validated address", async () => {
    mockDnsResolvesOnce("142.250.185.46");
    mockDnsResolvesOnce("93.184.216.34");
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "https://other.example.org/x" },
      }) as never
    );
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);

    await safeFetch("https://example.com/api");

    expect(Agent).toHaveBeenCalledTimes(2);
    const lookups = vi.mocked(Agent).mock.calls.map((c) => (c[0] as AgentOptions).connect?.lookup);
    const first = vi.fn();
    const second = vi.fn();
    lookups[0]?.("example.com", { all: true }, first);
    lookups[1]?.("other.example.org", { all: true }, second);
    expect(first).toHaveBeenCalledWith(null, [{ address: "142.250.185.46", family: 4 }]);
    expect(second).toHaveBeenCalledWith(null, [{ address: "93.184.216.34", family: 4 }]);
  });

  it("refuses an HTTPS redirect hop that rebinds to a blocked address", async () => {
    mockDnsResolvesOnce("142.250.185.46");
    mockDnsResolvesOnce("169.254.169.254");
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "https://other.example.org/x" },
      }) as never
    );

    await expect(safeFetch("https://example.com/api")).rejects.toThrow("Invalid or unsafe URL");
    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });

  it("still reaches self-hosted HTTPS services on a private network", async () => {
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);

    await safeFetch("https://192.168.1.50:8443/api");

    expect(undiciFetch).toHaveBeenCalledWith(
      "https://192.168.1.50:8443/api",
      expect.objectContaining({ dispatcher: expect.anything() })
    );
    const callback = vi.fn();
    capturedLookup()("192.168.1.50", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [{ address: "192.168.1.50", family: 4 }]);
  });

  it("rebuilds a global FormData body as an undici FormData", async () => {
    mockDnsResolvesOnce("142.250.185.46");
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);
    const form = new FormData();
    form.append("name", "value");

    await safeFetch("https://example.com/upload", { method: "POST", body: form });

    const init = vi.mocked(undiciFetch).mock.calls[0][1] as { body: unknown };
    expect(init.body).toBeInstanceOf(UndiciFormData);
    const sent = init.body as InstanceType<typeof UndiciFormData>;
    expect(sent.get("name")).toBe("value");
  });

  it("should reject URLs that resolve to metadata service IPs", async () => {
    // Mock DNS lookup to return a metadata service IP
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "169.254.169.254", family: 4 },
    ]);

    await expect(safeFetch("https://evil.example.com/")).rejects.toThrow("Invalid or unsafe URL");
  });

  it("should revalidate redirect targets before following them", async () => {
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "142.250.185.46", family: 4 }, // NOSONAR
    ]);
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "169.254.169.254", family: 4 }, // NOSONAR
    ]);
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "https://metadata-redirect.example.com/" },
      })
    );

    await expect(safeFetch("https://example.com/download")).rejects.toThrow(
      "Invalid or unsafe URL"
    );
    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });

  it("should refuse a credential-bearing request to a plain-HTTP URL with requireHttps", async () => {
    await expect(safeFetch("http://example.com/rpc", { requireHttps: true })).rejects.toThrow(
      "non-HTTPS"
    );
    expect(undiciFetch).not.toHaveBeenCalled();
  });

  it("should refuse to follow a redirect to a plain-HTTP hop with requireHttps", async () => {
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, {
        status: 307,
        headers: { location: "http://downgraded.example.com/rpc" },
      })
    );

    await expect(safeFetch("https://example.com/rpc", { requireHttps: true })).rejects.toThrow(
      "non-HTTPS"
    );
    // The insecure hop is never dialed -- only the first, HTTPS leg was fetched.
    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });

  it("should allow an all-HTTPS redirect chain with requireHttps", async () => {
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, { status: 307, headers: { location: "https://example.com/rpc2" } })
    );
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok"));

    const response = await safeFetch("https://example.com/rpc", { requireHttps: true });
    expect(await response.text()).toBe("ok");
    expect(undiciFetch).toHaveBeenCalledTimes(2);
  });

  it("httpsOnly follows a redirect to another HTTPS origin but refuses a plaintext hop", async () => {
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "https://ia800.us.archive.org/f" } })
    );
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok"));
    const ok = await safeFetch("https://example.com/d", { httpsOnly: true });
    expect(await ok.text()).toBe("ok");

    vi.mocked(undiciFetch).mockClear();
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "http://plain.example.com/f" } })
    );
    await expect(safeFetch("https://example.com/d", { httpsOnly: true })).rejects.toThrow(
      "non-HTTPS"
    );
    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });

  it("should refuse to follow a same-scheme redirect to a different origin with requireHttps", async () => {
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, {
        status: 307,
        headers: { location: "https://attacker.example/rpc" },
      })
    );

    await expect(safeFetch("https://example.com/rpc", { requireHttps: true })).rejects.toThrow(
      "different origin"
    );
    // The 307 preserves the request body, so a redirect to another HTTPS origin would
    // still hand a credential-bearing request to a host never validated as the target --
    // only the first, same-origin leg should ever be dialed.
    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });

  it("should follow a redirect to another HTTPS origin with httpsOnly, but not to plain HTTP", async () => {
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "https://cdn.example.net/a.json" } })
    );
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok"));
    const response = await safeFetch("https://example.com/a.json", { httpsOnly: true });
    expect(await response.text()).toBe("ok");
    expect(undiciFetch).toHaveBeenCalledTimes(2);

    vi.mocked(undiciFetch).mockClear();
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "http://downgraded.example.com/a" } })
    );
    await expect(safeFetch("https://example.com/a.json", { httpsOnly: true })).rejects.toThrow(
      "non-HTTPS"
    );
    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });

  it("should refuse a cross-origin redirect over plain HTTP with pinOrigin", async () => {
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, {
        status: 307,
        headers: { location: "http://attacker.example/rpc" },
      }) as never
    );

    await expect(safeFetch("http://example.com/rpc", { pinOrigin: true })).rejects.toThrow(
      "different origin"
    );
    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });

  it("should still follow a same-origin redirect over plain HTTP with pinOrigin", async () => {
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, { status: 307, headers: { location: "/rpc2" } }) as never
    );
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);

    const response = await safeFetch("http://example.com/rpc", { pinOrigin: true });
    expect(await response.text()).toBe("ok");
    expect(undiciFetch).toHaveBeenCalledTimes(2);
  });

  it("should follow a same-host HTTP to HTTPS upgrade with pinOrigin", async () => {
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, {
        status: 307,
        headers: { location: "https://example.com/rpc" },
      }) as never
    );
    mockDnsResolvesOnce();
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok"));

    const response = await safeFetch("http://example.com/rpc", {
      pinOrigin: true,
      headers: { Authorization: "Basic abc" },
    });
    expect(await response.text()).toBe("ok");
    const secondCall = vi.mocked(undiciFetch).mock.calls.at(-1)?.[1];
    expect(new Headers(secondCall?.headers).get("authorization")).toBe("Basic abc");
  });

  it("should strip Authorization/Cookie headers when a redirect crosses origins", async () => {
    // Initial request to example.com...
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "1.2.3.4", family: 4 },
    ]);
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "https://attacker.example/steal" },
      })
    );
    // ...redirected to a different origin, which must be revalidated too.
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "5.6.7.8", family: 4 },
    ]);
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok"));

    await safeFetch("https://example.com/rpc", {
      headers: {
        Authorization: "Basic secret",
        Cookie: "SID=secret",
        "Proxy-Authorization": "Basic proxy-secret",
        "X-Other": "keep-me",
      },
    });

    expect(undiciFetch).toHaveBeenCalledTimes(2);
    const redirectedHeaders = new Headers(vi.mocked(undiciFetch).mock.calls[1][1]?.headers);
    expect(redirectedHeaders.get("authorization")).toBeNull();
    expect(redirectedHeaders.get("cookie")).toBeNull();
    expect(redirectedHeaders.get("proxy-authorization")).toBeNull();
    expect(redirectedHeaders.get("x-other")).toBe("keep-me");
  });

  it("should preserve Authorization/Cookie headers when a redirect stays same-origin", async () => {
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "1.2.3.4", family: 4 },
    ]);
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "https://example.com/rpc2" },
      })
    );
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "1.2.3.4", family: 4 },
    ]);
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok"));

    await safeFetch("https://example.com/rpc", {
      headers: { Authorization: "Basic secret", Cookie: "SID=secret" },
    });

    expect(undiciFetch).toHaveBeenCalledTimes(2);
    const redirectedHeaders = new Headers(vi.mocked(undiciFetch).mock.calls[1][1]?.headers);
    expect(redirectedHeaders.get("authorization")).toBe("Basic secret");
    expect(redirectedHeaders.get("cookie")).toBe("SID=secret");
  });

  // Shared setup for the method-rewrite matrix below: one same-origin redirect
  // hop, then a successful response — only the initial status/method vary.
  async function fetchThroughRedirect(
    status: number,
    method: string,
    body?: string
  ): Promise<RequestInit | undefined> {
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "1.2.3.4", family: 4 },
    ]);
    vi.mocked(undiciFetch).mockResolvedValueOnce(
      new Response(null, { status, headers: { location: "https://example.com/rpc2" } })
    );
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "1.2.3.4", family: 4 },
    ]);
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok"));

    await safeFetch("https://example.com/rpc", { method, body });

    expect(undiciFetch).toHaveBeenCalledTimes(2);
    return vi.mocked(undiciFetch).mock.calls[1][1];
  }

  it.each([
    [303, "HEAD", undefined],
    [301, "PUT", "payload"],
    [302, "PATCH", "payload"],
    [301, "DELETE", "payload"],
  ])(
    "should preserve the request method and body on a %s redirect with method %s",
    async (status, method, body) => {
      const redirectedCall = await fetchThroughRedirect(status, method, body);
      expect(redirectedCall?.method).toBe(method);
      expect(redirectedCall?.body).toBe(body);
    }
  );

  it.each([
    [303, "POST"],
    [303, "PUT"],
    [301, "POST"],
    [302, "POST"],
  ])("should switch to GET on a %s redirect with method %s", async (status, method) => {
    const redirectedCall = await fetchThroughRedirect(status, method, "payload");
    expect(redirectedCall?.method).toBe("GET");
    expect(redirectedCall?.body).toBeUndefined();
  });

  it("should reject URLs that fail DNS resolution", async () => {
    // Mock DNS lookup to fail
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockRejectedValueOnce(
      new Error("ENOTFOUND")
    );

    await expect(safeFetch("https://non-existent-domain.com/")).rejects.toThrow(
      "Failed to resolve hostname"
    );
  });

  it("should allow private IPs by default for HTTPS", async () => {
    // Direct IP URL (no DNS lookup needed)
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok"));
    await safeFetch("https://192.168.1.1:8080/api");
    expect(undiciFetch).toHaveBeenCalledWith("https://192.168.1.1:8080/api", expect.any(Object));
  });

  it("should allow private IPs for HTTPS when allowPrivate is true", async () => {
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok"));

    await safeFetch("https://192.168.1.1:8080/api", { allowPrivate: true });

    expect(undiciFetch).toHaveBeenCalledWith("https://192.168.1.1:8080/api", expect.any(Object));
  });

  it("should reject if any resolved IP is unsafe (DNS Rebinding prevention)", async () => {
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "1.2.3.4", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ]);
    await expect(safeFetch("http://attack.com")).rejects.toThrow("Invalid or unsafe URL");
  });

  it("should reject URLs that resolve to empty addresses array", async () => {
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce(
      []
    );
    await expect(safeFetch("http://empty-dns.com")).rejects.toThrow("Invalid or unsafe URL");
  });

  it("should allow bracketed IPv6 literals for HTTPS", async () => {
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok"));

    await safeFetch("https://[::1]:8080/api");

    expect(undiciFetch).toHaveBeenCalledWith("https://[::1]:8080/api", expect.any(Object));
  });

  it("should allow bracketed IPv6 literals for HTTP and preserve the original URL", async () => {
    vi.mocked(undiciFetch).mockResolvedValueOnce(new Response("ok") as never);

    await safeFetch("http://[::1]:8080/api");

    // Original URL is preserved unchanged — the Host header comes from the URL itself.
    expect(undiciFetch).toHaveBeenCalledWith(
      "http://[::1]:8080/api",
      expect.objectContaining({ dispatcher: expect.anything() })
    );

    const lookup = capturedLookup();
    const callback = vi.fn();
    lookup("[::1]", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [{ address: "::1", family: 6 }]);
  });
});

describe("resolveSafeAddress", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns address and family for a safe IP", async () => {
    const result = await resolveSafeAddress("192.168.1.1");
    expect(result).toEqual({ address: "192.168.1.1", family: 4 });
  });

  it("strips IPv6 brackets and returns the bare address", async () => {
    const result = await resolveSafeAddress("[::1]");
    expect(result).toEqual({ address: "::1", family: 6 });
  });

  it("throws for an unsafe IP (link-local) passed directly", async () => {
    await expect(resolveSafeAddress("169.254.169.254")).rejects.toThrow("Invalid or unsafe URL");
  });

  it("resolves a hostname and returns the first address", async () => {
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "1.2.3.4", family: 4 },
    ]);
    const result = await resolveSafeAddress("example.com");
    expect(result).toEqual({ address: "1.2.3.4", family: 4 });
  });

  it("throws when DNS returns an empty address list", async () => {
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce(
      []
    );
    await expect(resolveSafeAddress("empty.example.com")).rejects.toThrow("Invalid or unsafe URL");
  });

  it("throws when a resolved address is unsafe", async () => {
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockResolvedValueOnce([
      { address: "169.254.169.254", family: 4 },
    ]);
    await expect(resolveSafeAddress("evil.example.com")).rejects.toThrow("Invalid or unsafe URL");
  });

  it("throws a descriptive error when DNS resolution fails", async () => {
    vi.mocked(dns.lookup as unknown as import("node:dns").LookupAddress[]).mockRejectedValueOnce(
      new Error("ENOTFOUND")
    );
    await expect(resolveSafeAddress("no-such-host.example.com")).rejects.toThrow(
      "Failed to resolve hostname: no-such-host.example.com"
    );
  });
});

describe("describeUnsafeUrl", () => {
  it("names a malformed URL", () => {
    expect(describeUnsafeUrl("http://[")).toMatch(/not valid/);
  });

  it("names a blocked address", () => {
    expect(describeUnsafeUrl("http://169.254.169.254")).toMatch(/blocked/);
  });

  it("names an unsupported scheme", () => {
    expect(describeUnsafeUrl("ftp://prowlarr:9696")).toMatch(/only http/);
  });
});
