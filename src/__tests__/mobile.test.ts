import { afterEach, describe, expect, it, vi } from "vitest";
import { mobileScreenshot } from "../mobile";

describe("mobileScreenshot", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("requests the existing Appium session screenshot", async () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ value: png.toString("base64") }) });
    vi.stubGlobal("fetch", fetchMock);
    const screenshot = mobileScreenshot({ serverUrl: "http://127.0.0.1:4723/wd/hub", sessionId: "abc-123" });
    expect(await screenshot()).toEqual(png);
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:4723/wd/hub/session/abc-123/screenshot");
  });
  it("rejects invalid session IDs and invalid screenshots", async () => {
    expect(() => mobileScreenshot({ serverUrl: "http://localhost:4723", sessionId: "../bad" })).toThrow();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ value: "bm90LXBuZw==" }) }));
    await expect(mobileScreenshot({ serverUrl: "http://localhost:4723", sessionId: "123" })()).rejects.toThrow("not a PNG");
  });
});
