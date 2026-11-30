import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as DbModule from "@/server/db";
import { RepositoryError } from "@/server/db/errors";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  createLearningRepositories: vi.fn(),
}));

vi.mock("@/features/auth/server/session", () => ({
  requireUser: mocks.requireUser,
}));

vi.mock("@/server/supabase/server", () => ({
  createSupabaseServerClient: mocks.createSupabaseServerClient,
}));

vi.mock("@/server/db", async (importOriginal) => {
  const actual = await importOriginal<typeof DbModule>();
  return { ...actual, createLearningRepositories: mocks.createLearningRepositories };
});

import { loadStudyPackDetail } from "@/features/ingestion/server/queries";

const STUDY_PACK_ID = "8f14e45f-ea3b-4c1d-9f2a-7d6c5b4a3210";

describe("loadStudyPackDetail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue({ id: "user-1" });
    mocks.createSupabaseServerClient.mockResolvedValue({});
  });

  it("returns null for a malformed study-pack id instead of throwing", async () => {
    mocks.createLearningRepositories.mockReturnValue({
      studyPacks: {
        getById: vi
          .fn()
          .mockRejectedValue(new RepositoryError("invalid_input", "studyPacks.getById")),
      },
    });

    await expect(loadStudyPackDetail("not-a-uuid")).resolves.toBeNull();
  });

  it("rethrows repository failures that are not input validation", async () => {
    mocks.createLearningRepositories.mockReturnValue({
      studyPacks: {
        getById: vi
          .fn()
          .mockRejectedValue(new RepositoryError("unavailable", "studyPacks.getById")),
      },
    });

    await expect(loadStudyPackDetail(STUDY_PACK_ID)).rejects.toMatchObject({
      code: "unavailable",
    });
  });
});
