import { z } from "zod";

import { MAX_SOURCE_CHARACTERS, MAX_UPLOAD_BYTES } from "@/features/ingestion/types";

export const ingestionStudyPackIdSchema = z.uuid({
  error: "Select a study pack.",
});

export const ingestionSourceIdSchema = z.uuid({
  error: "Select a source.",
});

export const ingestionAttemptIdSchema = z.uuid({
  error: "Select an upload.",
});

const ingestionTitleSchema = z
  .string({ error: "Enter a title." })
  .trim()
  .min(1, { error: "Enter a title." })
  .max(200, { error: "Use 200 characters or fewer." });

const optionalDescriptionSchema = z
  .string()
  .trim()
  .max(5000, { error: "Use 5000 characters or fewer." })
  .nullable()
  .optional();

export const createStudyPackInputSchema = z.object({
  title: ingestionTitleSchema,
  description: optionalDescriptionSchema,
});

export const deleteStudyPackInputSchema = z.object({
  studyPackId: ingestionStudyPackIdSchema,
});

export const startTextSourceInputSchema = z.object({
  studyPackId: ingestionStudyPackIdSchema,
  title: ingestionTitleSchema,
  text: z
    .string({ error: "Paste some text." })
    .min(1, { error: "Paste some text." })
    .max(MAX_SOURCE_CHARACTERS, {
      error: `Use ${MAX_SOURCE_CHARACTERS.toLocaleString("en-US")} characters or fewer.`,
    }),
});

const publicUrlSchema = z
  .string({ error: "Enter a public URL." })
  .trim()
  .min(1, { error: "Enter a public URL." })
  .max(2048, { error: "Use 2048 characters or fewer." })
  .refine((value) => /^https?:\/\/\S+$/i.test(value), {
    error: "Enter a valid public http(s) URL.",
  });

export const startWebpageSourceInputSchema = z.object({
  studyPackId: ingestionStudyPackIdSchema,
  title: ingestionTitleSchema,
  url: publicUrlSchema,
});

export const documentFileInputSchema = z.object({
  fileName: z
    .string({ error: "Choose a file." })
    .trim()
    .min(1, { error: "Choose a file." })
    .max(255, { error: "The file name is too long." }),
  mimeType: z.string().trim().max(255).default(""),
  byteSize: z
    .number()
    .int()
    .positive()
    .max(MAX_UPLOAD_BYTES, { error: "Files may be at most 10 MiB." }),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i, { error: "The file checksum is invalid." }),
});

export const startDocumentSourceInputSchema = z.object({
  studyPackId: ingestionStudyPackIdSchema,
  title: ingestionTitleSchema,
  file: documentFileInputSchema,
});

export const completeDocumentUploadInputSchema = z.object({
  sourceId: ingestionSourceIdSchema,
  attemptId: ingestionAttemptIdSchema,
});

export const retrySourceInputSchema = z.object({
  sourceId: ingestionSourceIdSchema,
  file: documentFileInputSchema.optional(),
});

export const sourceIdInputSchema = z.object({
  sourceId: ingestionSourceIdSchema,
});

export const attemptIdInputSchema = z.object({
  attemptId: ingestionAttemptIdSchema,
});

export type CreateStudyPackInput = z.infer<typeof createStudyPackInputSchema>;
export type StartTextSourceInput = z.infer<typeof startTextSourceInputSchema>;
export type StartWebpageSourceInput = z.infer<typeof startWebpageSourceInputSchema>;
export type StartDocumentSourceInput = z.infer<typeof startDocumentSourceInputSchema>;
export type DocumentFileInput = z.infer<typeof documentFileInputSchema>;
