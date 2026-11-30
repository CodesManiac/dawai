import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { extractSource } from "@/server/documents/parsers";
import { buildDocxZip, createDocumentXml } from "@/test/zip-builder";

const PERFORMANCE_BUDGET_MS = 15_000;

function fixture(name: string): Uint8Array {
  return new Uint8Array(
    readFileSync(join(process.cwd(), "src/server/documents/parsers/__fixtures__", name)),
  );
}

async function measure(label: string, action: () => Promise<unknown>): Promise<number> {
  const startedAt = performance.now();
  await action();
  const elapsed = performance.now() - startedAt;

  console.info(`[parser benchmark] ${label}: ${elapsed.toFixed(0)} ms`);

  return elapsed;
}

describe("parser performance", () => {
  it("extracts a 30-page PDF within the local budget", async () => {
    const elapsed = await measure("30-page PDF", () =>
      extractSource({ format: "pdf", bytes: fixture("multi-page.pdf") }),
    );

    expect(elapsed).toBeLessThan(PERFORMANCE_BUDGET_MS);
  }, 30_000);

  it("extracts a near-limit DOCX within the local budget", async () => {
    const paragraphs = Array.from({ length: 90 }, () => `${"Dawai study content. ".repeat(50)}`);
    const bytes = buildDocxZip(createDocumentXml(paragraphs), { method: 8 });
    const elapsed = await measure("near-limit DOCX", () =>
      extractSource({ format: "docx", bytes }),
    );

    expect(elapsed).toBeLessThan(PERFORMANCE_BUDGET_MS);
  }, 30_000);

  it("extracts a near-limit TXT file within the local budget", async () => {
    const bytes = Buffer.from("Dawai study content. ".repeat(4_500), "utf8");
    const elapsed = await measure("near-limit TXT", () => extractSource({ format: "txt", bytes }));

    expect(elapsed).toBeLessThan(PERFORMANCE_BUDGET_MS);
  }, 30_000);

  it("extracts a markup-heavy HTML page within the local budget", async () => {
    const paragraphs = Array.from(
      { length: 1_500 },
      (_, index) =>
        `<div class="lesson-card" data-index="${index}"><p>Dawai lesson ${index}.</p></div>`,
    );
    const bytes = Buffer.from(`<!doctype html><html><body>${paragraphs.join("")}</body></html>`);
    const elapsed = await measure("markup-heavy HTML", () =>
      extractSource({ format: "html", bytes }),
    );

    expect(elapsed).toBeLessThan(PERFORMANCE_BUDGET_MS);
  }, 30_000);
});
