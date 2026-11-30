import {
  getDocument,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";

import { findAscii } from "@/server/documents/parsers/bytes";
import { SourceExtractionError } from "@/server/documents/parsers/errors";
import {
  MAX_EXTRACTED_CHARACTERS,
  MAX_PARSER_DURATION_MS,
  MAX_PDF_PAGES,
} from "@/server/documents/parsers/limits";

export type ExtractedPdf = {
  text: string;
  pageCount: number;
};

function assertPdfSignature(bytes: Uint8Array): void {
  if (findAscii(bytes, "%PDF-", 0, 1_024) < 0) {
    throw new SourceExtractionError("invalid_signature", "The file is not a valid PDF.");
  }
}

function mapPdfError(error: unknown): SourceExtractionError {
  if (error instanceof SourceExtractionError) {
    return error;
  }

  const name = error instanceof Error ? error.name : "";

  if (name === "PasswordException") {
    return new SourceExtractionError(
      "encrypted_pdf",
      "Password-protected PDFs are not supported.",
      {
        cause: error,
      },
    );
  }

  return new SourceExtractionError("malformed_pdf", "The PDF could not be read.", { cause: error });
}

/**
 * Extract text with PDF.js in the Node.js legacy build.
 *
 * The worker is local to the package; no network fetch, evaluation, system
 * fonts, or image rendering is enabled. A page guard and early character guard
 * bound pathological documents before they can consume the full request budget.
 */
export async function extractPdfText(bytes: Uint8Array): Promise<ExtractedPdf> {
  assertPdfSignature(bytes);

  let loadingTask: PDFDocumentLoadingTask | null = null;
  let pdf: PDFDocumentProxy | null = null;
  let timedOut = false;

  const timeout = setTimeout(() => {
    timedOut = true;
    void loadingTask?.destroy();
  }, MAX_PARSER_DURATION_MS);

  try {
    // PDF.js requires a plain Uint8Array; Buffer instances are rejected even
    // though they are a Uint8Array subclass.
    const data = new Uint8Array(bytes);

    loadingTask = getDocument({
      data,
      verbosity: 0,
      stopAtErrors: true,
      useWorkerFetch: false,
      useSystemFonts: false,
      disableFontFace: true,
      disableAutoFetch: true,
      disableStream: true,
      enableXfa: false,
    });

    pdf = await loadingTask.promise;

    if (pdf.numPages < 1) {
      throw new SourceExtractionError("malformed_pdf", "The PDF has no pages.");
    }

    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new SourceExtractionError(
        "too_many_pages",
        `PDFs with more than ${MAX_PDF_PAGES} pages are not supported.`,
      );
    }

    let text = "";

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      if (timedOut) {
        throw new SourceExtractionError("malformed_pdf", "PDF extraction exceeded the time limit.");
      }

      const page = await pdf.getPage(pageNumber);

      try {
        const content = await page.getTextContent({ includeMarkedContent: false });

        for (const item of content.items) {
          if (!("str" in item)) {
            continue;
          }

          text += item.str;
          text += item.hasEOL ? "\n" : " ";
        }

        text += "\n\n";
      } finally {
        page.cleanup();
      }

      // A code point occupies at most two UTF-16 code units. This early guard
      // stops obvious over-limit documents before the full text is accumulated.
      if (text.length > MAX_EXTRACTED_CHARACTERS * 2) {
        throw new SourceExtractionError(
          "too_many_characters",
          `Sources may contain at most ${MAX_EXTRACTED_CHARACTERS.toLocaleString("en-US")} characters.`,
        );
      }
    }

    if (timedOut) {
      throw new SourceExtractionError("malformed_pdf", "PDF extraction exceeded the time limit.");
    }

    return {
      text,
      pageCount: pdf.numPages,
    };
  } catch (error) {
    if (timedOut) {
      throw new SourceExtractionError("malformed_pdf", "PDF extraction exceeded the time limit.", {
        cause: error,
      });
    }

    throw mapPdfError(error);
  } finally {
    clearTimeout(timeout);

    if (loadingTask) {
      await loadingTask.destroy().catch(() => undefined);
    }
  }
}
