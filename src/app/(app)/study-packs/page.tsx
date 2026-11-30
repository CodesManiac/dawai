import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, BookOpen, Layers3, ShieldCheck } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CleanupBanner } from "@/features/ingestion/components/cleanup-banner";
import { StudyPackCreateForm } from "@/features/ingestion/components/study-pack-create-form";
import { StudyPackDeleteButton } from "@/features/ingestion/components/study-pack-delete-button";
import { formatDate } from "@/features/ingestion/format";
import { loadCleanupStatus, loadStudyPacks } from "@/features/ingestion/server/queries";
import { MAX_SOURCES_PER_PACK, MAX_STUDY_PACKS } from "@/features/ingestion/types";

export const metadata: Metadata = {
  title: "Study packs",
  description: "Group sources into focused study packs.",
};

export default async function StudyPacksPage() {
  const [packs, cleanupStatus] = await Promise.all([loadStudyPacks(), loadCleanupStatus()]);
  const atLimit = packs.length >= MAX_STUDY_PACKS;

  return (
    <>
      <section className="relative isolate overflow-hidden border-b border-border">
        <div aria-hidden="true" className="hero-glow absolute inset-0 -z-20" />
        <div aria-hidden="true" className="blueprint-grid absolute inset-0 -z-10 opacity-50" />

        <div className="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6 sm:py-14 lg:px-8">
          <Badge variant="progress">
            <ShieldCheck aria-hidden="true" className="size-3" />
            Private source library
          </Badge>
          <h1 className="mt-5 max-w-2xl text-3xl leading-[1.08] font-extrabold tracking-[-0.045em] text-balance sm:text-4xl">
            Study packs
          </h1>
          <p className="mt-4 max-w-xl text-base leading-relaxed text-ink-muted">
            Group documents, pasted text, and public pages into one focused place. Extracted text
            stays read-only while grounded tutoring and audio lessons remain planned.
          </p>
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
        <CleanupBanner
          pendingCount={cleanupStatus.pending}
          deferredCount={cleanupStatus.deferred}
          nextEligibleAt={cleanupStatus.nextEligibleAt}
        />

        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <p className="text-[0.6875rem] font-bold tracking-[0.16em] text-progress uppercase">
                  Your library
                </p>
                <h2 className="mt-1 text-2xl font-extrabold tracking-[-0.03em]">
                  {packs.length === 0
                    ? "No study packs yet"
                    : `${packs.length} of ${MAX_STUDY_PACKS} study packs`}
                </h2>
              </div>
              <p className="text-xs text-ink-muted">
                Up to {MAX_STUDY_PACKS} packs, {MAX_SOURCES_PER_PACK} sources each.
              </p>
            </div>

            {packs.length === 0 ? (
              <Card className="border-dashed bg-transparent shadow-none">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Layers3 className="size-4 text-progress" aria-hidden="true" />
                    Start with one focused pack
                  </CardTitle>
                  <CardDescription>
                    Create a pack on the right, then add a PDF, DOCX, TXT file, pasted text, or a
                    public static HTML page.
                  </CardDescription>
                </CardHeader>
              </Card>
            ) : (
              <ul className="space-y-3">
                {packs.map((pack) => (
                  <li key={pack.id}>
                    <Card className="bg-surface/55 transition-colors hover:border-border-strong">
                      <CardContent className="flex flex-wrap items-start justify-between gap-4 p-5">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={pack.status === "active" ? "progress" : "outline"}>
                              {pack.status}
                            </Badge>
                            <span className="text-[0.6875rem] font-bold tracking-[0.12em] text-ink-muted/70 uppercase">
                              {pack.readySourceCount} ready / {pack.sourceCount} sources
                            </span>
                          </div>
                          <h3 className="mt-2 truncate text-lg font-bold tracking-tight text-foreground">
                            <Link
                              href={`/study-packs/${pack.id}`}
                              className="rounded-sm hover:underline hover:decoration-progress hover:decoration-2 hover:underline-offset-4"
                            >
                              {pack.title}
                            </Link>
                          </h3>
                          {pack.description ? (
                            <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-ink-muted">
                              {pack.description}
                            </p>
                          ) : null}
                          <p className="mt-2 text-xs text-ink-muted/70">
                            Updated {formatDate(pack.updatedAt)}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <Button asChild variant="outline" size="sm">
                            <Link href={`/study-packs/${pack.id}`}>
                              <BookOpen aria-hidden="true" />
                              Open
                              <ArrowRight aria-hidden="true" />
                            </Link>
                          </Button>
                          <StudyPackDeleteButton
                            studyPackId={pack.id}
                            title={pack.title}
                            sourceCount={pack.sourceCount}
                          />
                        </div>
                      </CardContent>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <aside className="lg:sticky lg:top-24 lg:self-start">
            <Card className="bg-surface/60">
              <CardHeader>
                <CardTitle>Create a study pack</CardTitle>
                <CardDescription>
                  {atLimit
                    ? `You have reached the ${MAX_STUDY_PACKS}-pack limit. Delete a pack to create another.`
                    : `You can create ${MAX_STUDY_PACKS - packs.length} more.`}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <StudyPackCreateForm
                  disabled={atLimit}
                  disabledMessage={`You have reached the ${MAX_STUDY_PACKS}-study-pack limit. Delete a pack to create another.`}
                />
              </CardContent>
            </Card>
          </aside>
        </div>
      </section>
    </>
  );
}
