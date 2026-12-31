/** Capture a PNG from an existing Appium/WebDriver session. */
export function mobileScreenshot(options: { serverUrl: string; sessionId: string }): () => Promise<Buffer> {
  const server = new URL(options.serverUrl);
  if (!["http:", "https:"].includes(server.protocol) || server.username || server.password || server.search || server.hash) {
    throw new Error("Appium serverUrl must be an HTTP(S) URL without credentials, query or fragment");
  }
  if (!options.sessionId || !/^[a-zA-Z0-9_-]+$/.test(options.sessionId)) {
    throw new Error("Invalid Appium session ID");
  }
  const endpoint = `${server.toString().replace(/\/$/, "")}/session/${options.sessionId}/screenshot`;
  return async () => {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Appium screenshot failed: HTTP ${response.status}`);
    const body = await response.json() as { value?: unknown };
    if (typeof body.value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.value)) {
      throw new Error("Appium did not return a base64 screenshot");
    }
    const screenshot = Buffer.from(body.value, "base64");
    if (!screenshot.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      throw new Error("Appium screenshot is not a PNG image");
    }
    return screenshot;
  };
}
