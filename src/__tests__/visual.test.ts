import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { compareUI, parseFigmaUrl } from "../visual";

function image(width: number, height: number, color: number) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = color; png.data[i + 1] = color; png.data[i + 2] = color; png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

describe("visual comparison", () => {
  it("parses Figma node URLs and rejects other hosts", () => {
    expect(parseFigmaUrl("https://www.figma.com/design/Abc123/name?node-id=12-34")).toEqual({ fileKey: "Abc123", nodeId: "12:34" });
    expect(() => parseFigmaUrl("https://example.com/design/Abc123?node-id=12-34")).toThrow();
  });
  it("reports matching, changed and differently sized images", async () => {
    const dir = await mkdtemp(join(tmpdir(), "visual-test-"));
    const baseline = join(dir, "baseline.png");
    await writeFile(baseline, image(4, 4, 0));
    const run = (buffer: Buffer) => compareUI({ design: { pngPath: baseline }, target: { screenshot: async () => buffer }, outputDir: join(dir, "output"), maxDiffRatio: 0 });
    expect((await run(image(4, 4, 0))).passed).toBe(true);
    const changed = await run(image(4, 4, 255));
    expect(changed.diffRatio).toBe(1);
    expect(changed.passed).toBe(false);
    expect(JSON.parse(await readFile(changed.files.report, "utf8")).diffPixels).toBe(16);
    const mismatch = await run(image(3, 4, 0));
    expect(mismatch.passed).toBe(false);
    expect(mismatch.diffRatio).toBeNull();
  });
});
