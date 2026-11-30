import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, BookOpen, Layers3 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CleanupBanner } from "@/features/ingestion/components/cleanup-banner";
import { SourceAddPanel } from "@/features/ingestion/components/source-add-panel";
import { SourceCard } from "@/features/ingestion/components/source-card";
import { StudyPackDeleteButton } from "@/features/ingestion/components/study-pack-delete-button";
import { formatDate } from "@/features/ingestion/format";
import { loadCleanupStatus, loadStudyPackDetail } from "@/features/ingestion/server/queries";
import { MAX_SOURCES_PER_PACK } from "@/features/ingestion/types";

type StudyPackPageProps = {
  params: Promise<{ id: string }>;
};

export async function generateMetadata({ params }: StudyPackPageProps): Promise<Metadata> {
  const { id } = await params;
  const detail = await loadStudyPackDetail(id);

  return {
    title: detail?.pack.title ?? "Study pack",
    description: detail?.pack.description ?? "Study pack sources and processing state.",
  };
}

export default async function StudyPackPage({ params }: StudyPackPageProps) {
  const { id } = await params;
  const [detail, cleanupStatus] = await Promise.all([loadStudyPackDetail(id), loadCleanupStatus()]);

  if (!detail) {
    notFound();
  }

  const { pack, sources } = detail;
  const readyCount = sources.filter((source) => source.status === "ready").length;
  const activeCount = sources.length - readyCount;

  return (
    <>
      <section className="border-b border-border">
        <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link href="/study-packs">
              <ArrowLeft aria-hidden="true" />
              All study packs
            </Link>
          </Button>

          <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={pack.status === "active" ? "progress" : "outline"}>
                  {pack.status}
                </Badge>
                <span className="text-[0.6875rem] font-bold tracking-[0.12em] text-ink-muted/70 uppercase">
                  {readyCount} ready · {activeCount} in progress · {sources.length}/
                  {MAX_SOURCES_PER_PACK} sources
                </span>
              </div>
              <h1 className="mt-3 max-w-3xl text-3xl leading-[1.08] font-extrabold tracking-[-0.045em] text-balance sm:text-4xl">
                {pack.title}
              </h1>
              {pack.description ? (
                <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ink-muted">
                  {pack.description}
                </p>
              ) : null}
              <p className="mt-2 text-xs text-ink-muted/70">Updated {formatDate(pack.updatedAt)}</p>
            </div>

            <StudyPackDeleteButton
              studyPackId={pack.id}
              title={pack.title}
              sourceCount={sources.length}
            />
          </div>
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        <CleanupBanner
          pendingCount={cleanupStatus.pending}
          deferredCount={cleanupStatus.deferred}
          nextEligibleAt={cleanupStatus.nextEligibleAt}
        />

        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_23rem]">
          <div>
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <p className="text-[0.6875rem] font-bold tracking-[0.16em] text-progress uppercase">
                  Sources
                </p>
                <h2 className="mt-1 text-2xl font-extrabold tracking-[-0.03em]">
                  {sources.length === 0 ? "No sources yet" : `${sources.length} sources`}
                </h2>
              </div>
              <p className="text-xs text-ink-muted">
                {readyCount} ready · {activeCount} need attention or processing
              </p>
            </div>

            {sources.length === 0 ? (
              <Card className="mt-4 border-dashed bg-transparent shadow-none">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Layers3 className="size-4 text-progress" aria-hidden="true" />
                    Add the first source
                  </CardTitle>
                  <CardDescription>
                    Upload a document, paste text, or fetch a public static HTML page. Processing
                    happens on the server and the extracted text stays read-only.
                  </CardDescription>
                </CardHeader>
              </Card>
            ) : (
              <ul className="mt-4 space-y-3">
                {sources.map((source) => (
                  <li key={source.id}>
                    <SourceCard source={source} />
                  </li>
                ))}
              </ul>
            )}
          </div>

          <aside className="lg:sticky lg:top-24 lg:self-start">
            <Card className="bg-surface/60">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <BookOpen className="size-4 text-progress" aria-hidden="true" />
                  Add a source
                </CardTitle>
                <CardDescription>
                  {sources.length} of {MAX_SOURCES_PER_PACK} source slots used. Deletion frees a
                  slot.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <SourceAddPanel studyPackId={pack.id} sourceCount={sources.length} />
              </CardContent>
            </Card>
          </aside>
        </div>
      </section>
    </>
  );
}
