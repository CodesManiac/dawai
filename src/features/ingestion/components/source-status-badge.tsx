import { AlertCircle, CheckCircle2, Clock3, LoaderCircle, UploadCloud } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import type { SourceDisplayStatus } from "@/features/ingestion/types";
import { cn } from "@/lib/utils";

type SourceStatusBadgeProps = {
  status: SourceDisplayStatus;
  className?: string;
};

const statusConfig = {
  uploading: {
    label: "Uploading",
    icon: UploadCloud,
    variant: "default" as const,
    className: "",
  },
  processing: {
    label: "Processing",
    icon: LoaderCircle,
    variant: "default" as const,
    className: "[&_svg]:motion-safe:animate-spin",
  },
  ready: {
    label: "Ready",
    icon: CheckCircle2,
    variant: "progress" as const,
    className: "",
  },
  failed: {
    label: "Failed",
    icon: AlertCircle,
    variant: "outline" as const,
    className: "border-danger/40 text-danger",
  },
  pending: {
    label: "Pending",
    icon: Clock3,
    variant: "outline" as const,
    className: "",
  },
} satisfies Record<
  SourceDisplayStatus,
  {
    label: string;
    icon: typeof UploadCloud;
    variant: "default" | "progress" | "outline";
    className: string;
  }
>;

function SourceStatusBadge({ status, className }: SourceStatusBadgeProps) {
  const config = statusConfig[status];
  const Icon = config.icon;

  return (
    <Badge variant={config.variant} className={cn(config.className, className)}>
      <Icon aria-hidden="true" className="size-3" />
      {config.label}
    </Badge>
  );
}

export { SourceStatusBadge };
