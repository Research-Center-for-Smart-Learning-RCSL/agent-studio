import { describe, expect, it } from "vitest";
import { clientIp, parseGeo } from "../src/lib/login-ip";
import { formatPlace, isPublicIp } from "../src/lib/login-place";

const headers = (values: Record<string, string>) => ({ get: (name: string) => values[name] ?? null });

describe("clientIp", () => {
  it("prefers X-Real-IP, which the proxy sets itself", () => {
    expect(clientIp(headers({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1, 203.0.113.9" }))).toBe("203.0.113.9");
  });

  it("falls back to the last X-Forwarded-For entry, not the first, which the client can write", () => {
    expect(clientIp(headers({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" }))).toBe("203.0.113.9");
  });

  it("unwraps IPv4-mapped IPv6 and rejects values that are not addresses", () => {
    expect(clientIp(headers({ "x-real-ip": "::ffff:203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientIp(headers({ "x-real-ip": "not-an-ip" }))).toBeNull();
    expect(clientIp(headers({}))).toBeNull();
  });
});

describe("isPublicIp", () => {
  it("rejects loopback, private, link-local and shared ranges", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.100.18", "169.254.1.1", "100.64.0.1", "::1", "fe80::1", "fd12::1", "ff02::1", "2001:db8::1"]) {
      expect(isPublicIp(ip), ip).toBe(false);
    }
  });

  it("accepts public addresses, including the edges next to private ranges", () => {
    for (const ip of ["8.8.8.8", "172.15.0.1", "172.32.0.1", "100.128.0.1", "2001:4860:4860::8888"]) {
      expect(isPublicIp(ip), ip).toBe(true);
    }
  });
});

describe("parseGeo", () => {
  it("reads the place and provider from a successful answer", () => {
    expect(parseGeo({ success: true, country: "Taiwan", country_code: "TW", region: "Taipei", city: "Taipei", connection: { isp: "Chunghwa Telecom Co., Ltd." } })).toEqual({
      countryCode: "TW", country: "Taiwan", region: "Taipei", city: "Taipei", isp: "Chunghwa Telecom Co., Ltd.",
    });
  });

  it("returns null for a failure or an answer with no place", () => {
    expect(parseGeo({ success: false, message: "Reserved range" })).toBeNull();
    expect(parseGeo({ success: true })).toBeNull();
    expect(parseGeo(null)).toBeNull();
  });
});

describe("formatPlace", () => {
  it("joins the parts and drops repeats and gaps", () => {
    expect(formatPlace({ city: "Taipei", region: "Taipei", country: "Taiwan" })).toBe("Taipei, Taiwan");
    expect(formatPlace({ city: null, region: null, country: "Japan" })).toBe("Japan");
    expect(formatPlace({ city: null, region: null, country: null })).toBe("");
  });
});
