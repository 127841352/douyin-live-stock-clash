import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const BUILD_ARTIFACTS = [
  'shared/dist',
  'server/dist',
  'bridge/dist',
  'client/dist',
  'shared/tsconfig.tsbuildinfo',
  'server/tsconfig.tsbuildinfo',
  'bridge/tsconfig.tsbuildinfo',
  'client/tsconfig.tsbuildinfo',
];

const SKIP_DIRS = new Set(['.git', 'node_modules', 'data', 'media']);

for (const rel of BUILD_ARTIFACTS) {
  const fullPath = path.join(repoRoot, rel);
  fs.rmSync(fullPath, { recursive: true, force: true });
}

function removeOsJunk(dirPath) {
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.endsWith('.app')) continue;
      removeOsJunk(fullPath);
    } else if (entry.isFile() && (entry.name === '.DS_Store' || entry.name.startsWith('._'))) {
      fs.rmSync(fullPath, { force: true });
    }
  }
}

removeOsJunk(repoRoot);
