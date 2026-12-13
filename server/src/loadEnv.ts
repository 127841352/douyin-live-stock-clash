import fs from 'node:fs';
import path from 'node:path';

/**
 * Loads optional local `.env` files using Node.js built-in `process.loadEnvFile` (>= 22.5).
 *
 * Precedence (highest to lowest):
 * 1. Explicit environment variables already set in the shell
 * 2. `<cwd>/.env` (if present)
 * 3. `<repoRoot>/.env` (if present and distinct from `<cwd>/.env`, e.g. under `npm run dev -w ...`)
 *
 * Never overwrites variables that are already present in `process.env`, and silently ignores
 * missing `.env` files.
 */
export function loadProjectEnvFiles(repoRootDir: string, cwd = process.cwd()): string[] {
  const candidates = [path.resolve(cwd, '.env'), path.resolve(repoRootDir, '.env')];
  const seen = new Set<string>();
  const loaded: string[] = [];

  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (!fs.existsSync(candidate)) continue;

    if (typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(candidate);
      loaded.push(candidate);
    }
  }

  return loaded;
}
