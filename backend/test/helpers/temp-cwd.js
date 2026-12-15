// Shared test helper: run `fn` inside a fresh temp directory as process.cwd().
//
// WARNING: process.chdir is process-global. Tests that use this helper must
// run sequentially (node:test's default for a single file) and must not be
// combined with concurrent tests that depend on cwd.
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';

export async function withTempCwd(prefix, fn) {
  // Create the dir, swap cwd, run, and always restore + clean up - even if
  // setup or the test body throws.
  let dir;
  const prev = process.cwd();
  try {
    dir = await mkdtemp(path.join(tmpdir(), prefix));
    process.chdir(dir);
    return await fn(dir);
  } finally {
    process.chdir(prev);
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
