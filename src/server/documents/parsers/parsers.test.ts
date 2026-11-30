import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import {
  MAX_EXTRACTED_CHARACTERS,
  MAX_FILE_BYTES,
  SourceExtractionError,
  extractSource,
} from "@/server/documents/parsers";
import { buildPdf } from "@/test/pdf-builder";
import { buildDocxZip, createDocumentXml } from "@/test/zip-builder";

function fixture(name: string): Uint8Array {
  return new Uint8Array(
    readFileSync(join(process.cwd(), "src/server/documents/parsers/__fixtures__", name)),
  );
}

async function extractionError(promise: Promise<unknown>): Promise<SourceExtractionError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SourceExtractionError);
    return error as SourceExtractionError;
  }

  throw new Error("Expected extraction to fail.");
}

describe("extractSource", () => {
  it("extracts text and a stable hash from a PDF", async () => {
    const result = await extractSource({ format: "pdf", bytes: fixture("minimal.pdf") });

    expect(result.text).toContain("Hello from Dawai PDF.");
    expect(result.metadata.pageCount).toBe(1);
    expect(result.characterCount).toBeGreaterThan(0);
    expect(result.wordCount).toBeGreaterThan(0);
    expect(result.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("extracts multi-page PDFs within the character limit", async () => {
    const result = await extractSource({ format: "pdf", bytes: fixture("multi-page.pdf") });

    expect(result.metadata.pageCount).toBe(30);
    expect(result.text).toContain("Page 30, line 22");
    expect(result.characterCount).toBeLessThan(MAX_EXTRACTED_CHARACTERS);
    expect(result.wordCount).toBeGreaterThan(1_000);
  });

  it("extracts DOCX text and validates the ZIP container first", async () => {
    const result = await extractSource({ format: "docx", bytes: fixture("minimal.docx") });

    expect(result.text).toContain("Hello from Dawai DOCX.");
    expect(result.text).toContain("café and naïve");
    expect(result.metadata.zipEntryCount).toBe(4);
    expect(result.wordCount).toBeGreaterThan(5);
  });

  it("decodes TXT strictly as UTF-8", async () => {
    const result = await extractSource({ format: "txt", bytes: fixture("sample.txt") });

    expect(result.text).toBe("Dawai helps you study.\n\nCafé — naïve.");
    expect(result.metadata.charset).toBe("utf-8");
    expect(result.wordCount).toBeGreaterThan(0);
  });

  it("extracts readable HTML without scripts, styles, or noscript content", async () => {
    const result = await extractSource({ format: "html", bytes: fixture("sample.html") });

    expect(result.text).toContain("Hello from Dawai HTML.");
    expect(result.text).toContain("Second paragraph with inline emphasis.");
    expect(result.text).toContain("Dawai\tMedicine");
    expect(result.text).not.toContain("window.secret");
    expect(result.text).not.toContain("should not be extracted");
    expect(result.metadata.charset).toBe("utf-8");
  });

  it("honors a windows-1252 meta charset", async () => {
    const result = await extractSource({ format: "html", bytes: fixture("windows-1252.html") });

    expect(result.text).toContain("“Hello”");
    expect(result.text).toContain("–");
    expect(result.text).toContain("café");
    expect(result.metadata.charset).toBe("windows-1252");
  });

  it("rejects invalid UTF-8 TXT files", async () => {
    const error = await extractionError(
      extractSource({ format: "txt", bytes: fixture("invalid-utf8.txt") }),
    );

    expect(error.code).toBe("invalid_utf8");
  });

  it("rejects an unsupported format at the runtime boundary", async () => {
    const error = await extractionError(
      extractSource({ format: "exe" as never, bytes: Buffer.from("MZ") }),
    );

    expect(error.code).toBe("unsupported_format");
  });

  it("rejects empty input", async () => {
    const error = await extractionError(extractSource({ format: "txt", bytes: new Uint8Array() }));

    expect(error.code).toBe("empty_input");
  });

  it("rejects files larger than 10 MiB", async () => {
    const error = await extractionError(
      extractSource({ format: "txt", bytes: new Uint8Array(MAX_FILE_BYTES + 1) }),
    );

    expect(error.code).toBe("file_too_large");
  });

  it("rejects over-limit extracted text without truncating it", async () => {
    const bytes = Buffer.from("a".repeat(MAX_EXTRACTED_CHARACTERS + 1), "utf8");
    const error = await extractionError(extractSource({ format: "txt", bytes }));

    expect(error.code).toBe("too_many_characters");
    expect(error.message).toContain("100,000");
  });

  it("rejects whitespace-only sources", async () => {
    const error = await extractionError(
      extractSource({ format: "txt", bytes: Buffer.from(" \n\t\n", "utf8") }),
    );

    expect(error.code).toBe("empty_text");
  });

  it("rejects a file with the wrong PDF signature", async () => {
    const error = await extractionError(
      extractSource({ format: "pdf", bytes: Buffer.from("not a pdf", "utf8") }),
    );

    expect(error.code).toBe("invalid_signature");
  });

  it("rejects a malformed PDF", async () => {
    const error = await extractionError(
      extractSource({ format: "pdf", bytes: Buffer.from("%PDF-1.7\nnot an object\n", "utf8") }),
    );

    expect(error.code).toBe("malformed_pdf");
  });

  it("rejects PDFs over the page guard", async () => {
    const bytes = buildPdf(Array.from({ length: 501 }, (_, index) => [`Page ${index + 1}`]));
    const error = await extractionError(extractSource({ format: "pdf", bytes }));

    expect(error.code).toBe("too_many_pages");
  });

  it("rejects a file with the wrong DOCX signature", async () => {
    const error = await extractionError(
      extractSource({ format: "docx", bytes: Buffer.from("not a docx", "utf8") }),
    );

    expect(error.code).toBe("invalid_signature");
  });

  it("rejects a malformed DOCX ZIP", async () => {
    const error = await extractionError(
      extractSource({ format: "docx", bytes: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]) }),
    );

    expect(error.code).toBe("malformed_docx");
  });

  it("handles a DOCX with deflated entries", async () => {
    const bytes = buildDocxZip(createDocumentXml(["Deflated DOCX content."]), { method: 8 });
    const result = await extractSource({ format: "docx", bytes });

    expect(result.text).toContain("Deflated DOCX content.");
  });

  it("does not resolve external entities in DOCX XML", async () => {
    const directory = mkdtempSync(join(tmpdir(), "dawai-xxe-"));
    const sentinelPath = join(directory, "sentinel.txt");
    const sentinel = "DAWAI_XXE_SENTINEL";
    writeFileSync(sentinelPath, sentinel, "utf8");

    const document = createDocumentXml(["Before entity."])
      .replace(
        "<w:document",
        `<!DOCTYPE w:document [<!ENTITY xxe SYSTEM "${pathToFileURL(sentinelPath).href}">]><w:document`,
      )
      .replace("<w:body>", "<w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p>");
    const bytes = buildDocxZip(document);

    let result: Awaited<ReturnType<typeof extractSource>> | null = null;

    try {
      result = await extractSource({ format: "docx", bytes });
    } catch (error) {
      expect(error).toBeInstanceOf(SourceExtractionError);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }

    expect(result?.text ?? "").not.toContain(sentinel);
  });
});
