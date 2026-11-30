import { z } from "zod";

import { SOURCE_TYPES, STUDY_PACK_STATUSES } from "@/server/db/types";

export const uuidSchema = z.uuid({
  error: "Enter a valid identifier.",
});

const titleSchema = z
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

const optionalCodeSchema = z
  .string()
  .trim()
  .max(40, { error: "Use 40 characters or fewer." })
  .nullable()
  .optional();

const optionalDisplayNameSchema = z
  .string()
  .trim()
  .max(80, { error: "Use 80 characters or fewer." })
  .nullable()
  .optional();

const metadataSchema = z.record(z.string(), z.unknown());

const optionalSourceTextSchema = z
  .string()
  .max(100_000, { error: "Use 100,000 characters or fewer." })
  .nullable()
  .optional();

const optionalSourceUrlSchema = z
  .string()
  .trim()
  .max(2048, { error: "Use 2048 characters or fewer." })
  .refine((value) => value.length === 0 || /^https?:\/\/\S+$/i.test(value), {
    error: "Enter a valid http(s) URL.",
  })
  .nullable()
  .optional();

function hasAtLeastOneValue(values: Record<string, unknown>): boolean {
  return Object.values(values).some((value) => value !== undefined);
}

function hasText(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export const profileUpdateSchema = z
  .object({
    displayName: optionalDisplayNameSchema,
    learningPreferences: metadataSchema.optional(),
  })
  .refine(hasAtLeastOneValue, {
    error: "Provide at least one profile field to update.",
  });

export const courseCreateSchema = z.object({
  code: optionalCodeSchema,
  title: titleSchema,
  description: optionalDescriptionSchema,
});

export const courseUpdateSchema = courseCreateSchema.partial().refine(hasAtLeastOneValue, {
  error: "Provide at least one course field to update.",
});

export const studyPackCreateSchema = z.object({
  courseId: uuidSchema.nullable().optional(),
  title: titleSchema,
  description: optionalDescriptionSchema,
  status: z.enum(STUDY_PACK_STATUSES).optional(),
});

export const studyPackUpdateSchema = studyPackCreateSchema.partial().refine(hasAtLeastOneValue, {
  error: "Provide at least one study pack field to update.",
});

const sourceCreateShape = {
  studyPackId: uuidSchema,
  type: z.enum(SOURCE_TYPES),
  title: titleSchema,
  metadata: metadataSchema.optional(),
  sourceUrl: optionalSourceUrlSchema,
  textContent: optionalSourceTextSchema,
};

// Status, failure state, upload paths, extraction results, and ownership are
// protected database columns written only by the service-role ingestion RPCs.
// Strict objects reject attempts to smuggle those fields through the Task 003
// repository instead of silently dropping them.
export const sourceCreateSchema = z
  .strictObject(sourceCreateShape)
  .superRefine((value, context) => {
    if (value.type === "document" && (hasText(value.sourceUrl) || hasText(value.textContent))) {
      context.addIssue({
        code: "custom",
        path: ["type"],
        message: "Document sources are created by the upload flow, not with a URL or pasted text.",
      });
    }

    if (value.type === "text" && hasText(value.sourceUrl)) {
      context.addIssue({
        code: "custom",
        path: ["type"],
        message: "Text sources use pasted text, not a URL.",
      });
    }

    if (value.type === "text" && !hasText(value.textContent)) {
      context.addIssue({
        code: "custom",
        path: ["textContent"],
        message: "Paste the text for this source.",
      });
    }

    if ((value.type === "webpage" || value.type === "video") && hasText(value.textContent)) {
      context.addIssue({
        code: "custom",
        path: ["type"],
        message: "Web and video sources use a URL, not pasted text.",
      });
    }

    if ((value.type === "webpage" || value.type === "video") && !hasText(value.sourceUrl)) {
      context.addIssue({
        code: "custom",
        path: ["sourceUrl"],
        message: "Enter the public URL for this source.",
      });
    }
  });

export const sourceIdsSchema = z.array(uuidSchema).max(10);

export const sourceUpdateSchema = z
  .strictObject({
    title: titleSchema.optional(),
    metadata: metadataSchema.optional(),
  })
  .refine(hasAtLeastOneValue, {
    error: "Provide at least one source field to update.",
  });

export const studyPackListFilterSchema = z.object({
  courseId: uuidSchema.nullable().optional(),
});

export type UpdateProfileInput = z.infer<typeof profileUpdateSchema>;
export type CreateCourseInput = z.infer<typeof courseCreateSchema>;
export type UpdateCourseInput = z.infer<typeof courseUpdateSchema>;
export type CreateStudyPackInput = z.infer<typeof studyPackCreateSchema>;
export type UpdateStudyPackInput = z.infer<typeof studyPackUpdateSchema>;
export type CreateSourceInput = z.infer<typeof sourceCreateSchema>;
export type UpdateSourceInput = z.infer<typeof sourceUpdateSchema>;
export type StudyPackListFilterInput = z.infer<typeof studyPackListFilterSchema>;
export type SourceIdsInput = z.infer<typeof sourceIdsSchema>;
