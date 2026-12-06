import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return [full];
  });
}

describe("AI import boundaries", () => {
  it("keeps vendor AI SDK imports inside the gateway adapter only", () => {
    const sourceFiles = walk(path.resolve(process.cwd(), "src")).filter((file) =>
      /\.(ts|tsx)$/.test(file),
    );

    const offenders = sourceFiles.filter((file) => {
      const relative = path.relative(process.cwd(), file);
      if (relative === "src/server/ai/providers/gateway.ts") return false;
      const content = readFileSync(file, "utf8");
      return /from\s+["'](?:ai|@ai-sdk\/[^"']+)["']/.test(content);
    });

    expect(offenders).toEqual([]);
  });

  it("does not give features, app, components, or lib a direct provider adapter import path", () => {
    const roots = ["src/features", "src/app", "src/components", "src/lib"]
      .map((root) => path.resolve(process.cwd(), root))
      .filter((root) => {
        try {
          readdirSync(root);
          return true;
        } catch {
          return false;
        }
      });

    const files = roots.flatMap(walk).filter((file) => /\.(ts|tsx)$/.test(file));
    const offenders = files.filter((file) => {
      const content = readFileSync(file, "utf8");
      return (
        /@\/server\/ai\/providers\//.test(content) ||
        /from\s+["'](?:ai|@ai-sdk\/[^"']+)["']/.test(content)
      );
    });

    expect(offenders).toEqual([]);
  });

  it("keeps server provider adapter imports inside runtime and provider modules", () => {
    const serverFiles = walk(path.resolve(process.cwd(), "src/server")).filter((file) =>
      /\.(ts|tsx)$/.test(file),
    );

    const allowed = new Set([
      "src/server/ai/runtime.ts",
      "src/server/ai/providers/fake.ts",
      "src/server/ai/providers/gateway.ts",
    ]);

    const offenders = serverFiles.filter((file) => {
      const relative = path.relative(process.cwd(), file);
      if (allowed.has(relative)) return false;
      if (/\.test\.tsx?$/.test(relative)) return false;
      const content = readFileSync(file, "utf8");
      return /@\/server\/ai\/providers\//.test(content);
    });

    expect(offenders).toEqual([]);
  });
});
