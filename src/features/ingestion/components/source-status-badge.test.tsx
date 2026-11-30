import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SourceStatusBadge } from "@/features/ingestion/components/source-status-badge";

describe("SourceStatusBadge", () => {
  it.each([
    ["uploading", "Uploading"],
    ["processing", "Processing"],
    ["ready", "Ready"],
    ["failed", "Failed"],
    ["pending", "Pending"],
  ] as const)("renders the %s status with a text label", (status, label) => {
    render(<SourceStatusBadge status={status} />);

    expect(screen.getByText(label)).toBeInTheDocument();
  });
});
