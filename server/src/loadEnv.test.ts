import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadProjectEnvFiles } from './loadEnv.js';

describe('loadProjectEnvFiles', () => {
  const tempDirs: string[] = [];
  const touchedKeys = [
    'LIVESTOCK_TEST_SHELL',
    'LIVESTOCK_TEST_CWD',
    'LIVESTOCK_TEST_ROOT',
    'LIVESTOCK_TEST_OVERRIDE',
  ];

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'livestock-env-test-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const key of touchedKeys) {
      delete process.env[key];
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns empty list cleanly when no .env files exist', () => {
    const root = makeTempDir();
    const loaded = loadProjectEnvFiles(root, root);
    expect(loaded).toEqual([]);
  });

  it('loads repo-root .env under workspace cwd and preserves shell > cwd > root precedence', () => {
    const root = makeTempDir();
    const workspaceDir = path.join(root, 'server');
    fs.mkdirSync(workspaceDir, { recursive: true });

    fs.writeFileSync(
      path.join(root, '.env'),
      [
        'LIVESTOCK_TEST_SHELL=from-root',
        'LIVESTOCK_TEST_ROOT=only-root',
        'LIVESTOCK_TEST_OVERRIDE=from-root',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(workspaceDir, '.env'),
      [
        'LIVESTOCK_TEST_SHELL=from-cwd',
        'LIVESTOCK_TEST_CWD=only-cwd',
        'LIVESTOCK_TEST_OVERRIDE=from-cwd',
      ].join('\n'),
      'utf8'
    );

    process.env.LIVESTOCK_TEST_SHELL = 'from-shell';

    const loaded = loadProjectEnvFiles(root, workspaceDir);
    expect(loaded).toEqual([
      path.resolve(workspaceDir, '.env'),
      path.resolve(root, '.env'),
    ]);
    expect(process.env.LIVESTOCK_TEST_SHELL).toBe('from-shell');
    expect(process.env.LIVESTOCK_TEST_CWD).toBe('only-cwd');
    expect(process.env.LIVESTOCK_TEST_ROOT).toBe('only-root');
    expect(process.env.LIVESTOCK_TEST_OVERRIDE).toBe('from-cwd');
  });

  it('loads repo-root .env when running from a workspace directory without its own .env', () => {
    const root = makeTempDir();
    const workspaceDir = path.join(root, 'server');
    fs.mkdirSync(workspaceDir, { recursive: true });

    fs.writeFileSync(path.join(root, '.env'), 'LIVESTOCK_TEST_ROOT=workspace-inherited\n', 'utf8');

    const loaded = loadProjectEnvFiles(root, workspaceDir);
    expect(loaded).toEqual([path.resolve(root, '.env')]);
    expect(process.env.LIVESTOCK_TEST_ROOT).toBe('workspace-inherited');
  });
});
