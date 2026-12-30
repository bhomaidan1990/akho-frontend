import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";

type Region = { x: number; y: number; width: number; height: number };
type Mask = Region & { reason: string };

export async function compareRegionToPenpotExport(
  page: Page,
  args: { actualPng: Buffer; referencePng: Buffer; region: Region; mask: Mask[]; name: string },
) {
  const result = await page.evaluate(
    async ({ actual, reference, region, mask }) => {
      const load = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = src;
        });
      const [actualImg, referenceImg] = await Promise.all([
        load(`data:image/png;base64,${actual}`),
        load(`data:image/png;base64,${reference}`),
      ]);
      const width = Math.min(region.width, actualImg.width);
      const height = Math.min(region.height, actualImg.height);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(referenceImg, region.x, region.y, width, height, 0, 0, width, height);
      const referenceData = ctx.getImageData(0, 0, width, height);
      const referencePng = canvas.toDataURL("image/png");
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(actualImg, 0, 0);
      const actualData = ctx.getImageData(0, 0, width, height);
      let changed = 0;
      let compared = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const at = (y * width + x) * 4;
          const masked = mask.some(
            (m) => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height,
          );
          const delta = Math.max(
            Math.abs(referenceData.data[at] - actualData.data[at]),
            Math.abs(referenceData.data[at + 1] - actualData.data[at + 1]),
            Math.abs(referenceData.data[at + 2] - actualData.data[at + 2]),
          );
          if (!masked) compared++;
          if (!masked && delta > 24) {
            changed++;
            actualData.data[at] = 255;
            actualData.data[at + 1] = 0;
            actualData.data[at + 2] = 0;
          } else if (masked) {
            actualData.data[at] = 128;
            actualData.data[at + 1] = 128;
            actualData.data[at + 2] = 128;
          }
        }
      }
      ctx.putImageData(actualData, 0, 0);
      return {
        changed,
        compared,
        ratio: compared === 0 ? 1 : changed / compared,
        width,
        height,
        referencePng,
        diffPng: canvas.toDataURL("image/png"),
      };
    },
    {
      actual: args.actualPng.toString("base64"),
      reference: args.referencePng.toString("base64"),
      region: args.region,
      mask: args.mask,
    },
  );
  const dir = join(process.cwd(), "design-diff");
  mkdirSync(dir, { recursive: true });
  const fromDataUrl = (url: string) => Buffer.from(url.split(",")[1], "base64");
  writeFileSync(join(dir, `${args.name}-actual.png`), args.actualPng);
  writeFileSync(join(dir, `${args.name}-reference.png`), fromDataUrl(result.referencePng));
  writeFileSync(join(dir, `${args.name}-diff.png`), fromDataUrl(result.diffPng));
  writeFileSync(
    join(dir, `${args.name}.json`),
    JSON.stringify(
      { region: args.region, mask: args.mask, changed: result.changed, compared: result.compared, ratio: result.ratio },
      null,
      2,
    ),
  );
  return result;
}
