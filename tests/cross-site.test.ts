import { describe, expect, it } from "vitest";
import { isCrossSite } from "../src/lib/cross-site";

const request = (headers: Record<string, string> = {}, url = "http://studio.test/api/classes/c1/results") => new Request(url, { headers });

describe("a request another site started", () => {
  it("is told by Sec-Fetch-Site: only this origin, or a direct visit with no page behind it, is let in", () => {
    expect(isCrossSite(request({ "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(isCrossSite(request({ "sec-fetch-site": "none" }))).toBe(false);
    expect(isCrossSite(request({ "sec-fetch-site": "cross-site" }))).toBe(true);
    // A sibling subdomain is not this app.
    expect(isCrossSite(request({ "sec-fetch-site": "same-site" }))).toBe(true);
    expect(isCrossSite(request({ "sec-fetch-site": "" }))).toBe(true);
  });

  it("trusts Sec-Fetch-Site over the other headers when it is there", () => {
    expect(isCrossSite(request({ "sec-fetch-site": "same-origin", origin: "https://evil.example" }))).toBe(false);
    expect(isCrossSite(request({ "sec-fetch-site": "cross-site", origin: "http://studio.test", host: "studio.test" }))).toBe(true);
  });

  it("falls back to Origin and Referer for a browser without it, against the host the browser asked for", () => {
    expect(isCrossSite(request({ host: "studio.test", origin: "http://studio.test" }))).toBe(false);
    expect(isCrossSite(request({ host: "studio.test", referer: "http://studio.test/classes/c1?tab=results" }))).toBe(false);
    expect(isCrossSite(request({ host: "studio.test", origin: "https://evil.example" }))).toBe(true);
    expect(isCrossSite(request({ host: "studio.test", referer: "https://evil.example/page" }))).toBe(true);
    expect(isCrossSite(request({ host: "studio.test", origin: "null" }))).toBe(true);
    expect(isCrossSite(request({ host: "studio.test", referer: "not a url" }))).toBe(true);
    // Behind the reverse proxy the public name arrives in X-Forwarded-Host.
    const proxy = { host: "192.168.100.18:8040", "x-forwarded-host": "studio.rcsl.online", "x-forwarded-proto": "https" };
    expect(isCrossSite(request({ ...proxy, origin: "https://studio.rcsl.online" }))).toBe(false);
    expect(isCrossSite(request({ host: "192.168.100.18:8040", "x-forwarded-host": "studio.rcsl.online, proxy.internal", origin: "https://evil.example" }))).toBe(true);
    // A chain of proxies lists the public name first.
    expect(isCrossSite(request({ ...proxy, "x-forwarded-host": "studio.rcsl.online, proxy.internal", origin: "https://studio.rcsl.online" }))).toBe(false);
    expect(isCrossSite(request({ ...proxy, origin: "http://studio.rcsl.online" }))).toBe(true);
    expect(isCrossSite(request({ ...proxy, referer: "http://studio.rcsl.online/classes/c1" }))).toBe(true);
  });

  it("lets a request through that carries none of the three, since a script or a browser typing the address sends none", () => {
    expect(isCrossSite(request())).toBe(false);
    expect(isCrossSite(request({ host: "studio.test" }))).toBe(false);
  });
});
