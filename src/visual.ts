import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { generateText } from "ai";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import { getModelId } from "./config";
import { resolveModel } from "./models";

export type CompareUIOptions = {
  design: { figmaUrl: string; nodeId?: string; token?: string; scale?: number } | { pngPath: string };
  target: { page: Page; url?: string; viewport?: { width: number; height: number }; fullPage?: boolean }
    | { screenshot: () => Promise<Buffer> };
  outputDir: string;
  /** Maximum fraction of differing pixels, between 0 and 1. */
  maxDiffRatio?: number;
  /** Per-pixel color sensitivity, between 0 and 1. */
  pixelThreshold?: number;
  /** Optional diagnostic; it does not override the pixel comparison. */
  aiAnalysis?: boolean;
};

export type VisualResult = {
  passed: boolean;
  reason: string;
  designSize: { width: number; height: number };
  actualSize: { width: number; height: number };
  diffPixels: number | null;
  diffRatio: number | null;
  aiAnalysis?: string;
  aiError?: string;
  files: { design: string; actual: string; diff?: string; report: string };
};

export function parseFigmaUrl(value: string, overrideNodeId?: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !["figma.com", "www.figma.com"].includes(url.hostname)) {
    throw new Error("Expected an HTTPS figma.com design URL");
  }
  const match = url.pathname.match(/^\/(?:file|design)\/([a-zA-Z0-9]+)(?:\/|$)/);
  const nodeId = (overrideNodeId ?? url.searchParams.get("node-id") ?? "").replace(/-/g, ":");
  if (!match || !/^\d+:\d+$/.test(nodeId)) throw new Error("Figma URL must contain a file key and frame node-id");
  return { fileKey: match[1], nodeId };
}

async function designImage(design: CompareUIOptions["design"]): Promise<Buffer> {
  if ("pngPath" in design) return readFile(design.pngPath);
  const { fileKey, nodeId } = parseFigmaUrl(design.figmaUrl, design.nodeId);
  const token = design.token ?? process.env.FIGMA_ACCESS_TOKEN;
  if (!token) throw new Error("FIGMA_ACCESS_TOKEN is required to export a Figma frame");
  const scale = design.scale ?? 1;
  if (!Number.isFinite(scale) || scale < 0.01 || scale > 4) throw new Error("Figma scale must be between 0.01 and 4");
  const api = new URL(`https://api.figma.com/v1/images/${fileKey}`);
  api.searchParams.set("ids", nodeId);
  api.searchParams.set("format", "png");
  api.searchParams.set("scale", String(scale));
  const response = await fetch(api, { headers: { "X-Figma-Token": token }, redirect: "error" });
  if (!response.ok) throw new Error(`Figma export failed: HTTP ${response.status}`);
  const body = await response.json() as { images?: Record<string, string | null>; err?: string };
  const imageUrl = body.images?.[nodeId];
  if (!imageUrl) throw new Error(`Figma could not export node ${nodeId}: ${body.err ?? "check access and node ID"}`);
  const image = await fetch(imageUrl);
  if (!image.ok) throw new Error(`Figma image download failed: HTTP ${image.status}`);
  return Buffer.from(await image.arrayBuffer());
}

export async function compareUI(options: CompareUIOptions): Promise<VisualResult> {
  const maxDiffRatio = options.maxDiffRatio ?? 0.02;
  const pixelThreshold = options.pixelThreshold ?? 0.1;
  for (const [name, value] of [["maxDiffRatio", maxDiffRatio], ["pixelThreshold", pixelThreshold]] as const) {
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${name} must be between 0 and 1`);
  }
  const designBuffer = await designImage(options.design);
  let actualBuffer: Buffer;
  if ("page" in options.target) {
    const { page, url, viewport, fullPage } = options.target;
    if (viewport) await page.setViewportSize(viewport);
    if (url) await page.goto(url, { waitUntil: "load" });
    await page.evaluate("document.fonts.ready");
    actualBuffer = await page.screenshot({ type: "png", fullPage: fullPage ?? false, animations: "disabled" });
  } else {
    actualBuffer = await options.target.screenshot();
  }
  const design = PNG.sync.read(designBuffer);
  const actual = PNG.sync.read(actualBuffer);
  await mkdir(options.outputDir, { recursive: true });
  const files: VisualResult["files"] = { design: join(options.outputDir, "design.png"), actual: join(options.outputDir, "actual.png"), report: join(options.outputDir, "report.json") };
  await Promise.all([writeFile(files.design, designBuffer), writeFile(files.actual, actualBuffer)]);
  const sameSize = design.width === actual.width && design.height === actual.height;
  let diffPixels: number | null = null;
  let diffRatio: number | null = null;
  if (sameSize) {
    const diff = new PNG({ width: design.width, height: design.height });
    diffPixels = pixelmatch(design.data, actual.data, diff.data, design.width, design.height, { threshold: pixelThreshold });
    diffRatio = diffPixels / (design.width * design.height);
    files.diff = join(options.outputDir, "diff.png");
    await writeFile(files.diff, PNG.sync.write(diff));
  }
  const passed = diffRatio !== null && diffRatio <= maxDiffRatio;
  const result: VisualResult = {
    passed, reason: sameSize ? `Pixel difference ${(diffRatio! * 100).toFixed(2)}% (limit ${(maxDiffRatio * 100).toFixed(2)}%)` : "Image dimensions differ; align viewport, scale and device pixel ratio before comparing",
    designSize: { width: design.width, height: design.height }, actualSize: { width: actual.width, height: actual.height }, diffPixels, diffRatio, files,
  };
  if (options.aiAnalysis) {
    try {
      const response = await generateText({ model: resolveModel(getModelId("assertionSecondary")), messages: [{ role: "user", content: [
        { type: "text", text: "Compare the first image (design) with the second (actual UI). List observable differences in layout, text, color and missing elements. Do not infer unseen details." },
        { type: "image", image: designBuffer }, { type: "image", image: actualBuffer },
      ] }] });
      result.aiAnalysis = response.text;
    } catch (error) { result.aiError = error instanceof Error ? error.message : String(error); }
  }
  await writeFile(files.report, JSON.stringify(result, null, 2));
  return result;
}
