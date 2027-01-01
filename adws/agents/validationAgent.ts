import { readdirSync, readFileSync, existsSync } from "fs";
import { join } from "path";

export interface MismatchItem {
  type: "plan_only" | "scenario_only" | "conflicting";
  description: string;
  planReference?: string;
  scenarioReference?: string;
}

export interface ValidationResult {
  aligned: boolean;
  mismatches: MismatchItem[];
  summary: string;
}

export const validationResultSchema: Record<string, unknown> = {
  type: 'object',
  required: ['aligned', 'mismatches', 'summary'],
  properties: {
    aligned: { type: 'boolean' },
    mismatches: {
      type: 'array',
      items: {
        type: 'object',
        required: ['type', 'description'],
        properties: {
          type: { type: 'string', enum: ['plan_only', 'scenario_only', 'conflicting'] },
          description: { type: 'string' },
          planReference: { type: 'string' },
          scenarioReference: { type: 'string' },
        },
      },
    },
    summary: { type: 'string' },
  },
};

export function findScenarioFiles(issueNumber: number, worktreePath: string): string[] {
  const tag = `@adw-${issueNumber}`;
  const results: string[] = [];

  function scanDir(dir: string): void {
    if (!existsSync(dir)) return;
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        scanDir(fullPath);
      } else if (entry.isFile() && entry.name.endsWith(".feature")) {
        try {
          const content = readFileSync(fullPath, "utf-8");
          if (content.includes(tag)) {
            results.push(fullPath);
          }
        } catch {
          // skip unreadable files
        }
      }
    }
  }

  scanDir(worktreePath);
  return results;
}
