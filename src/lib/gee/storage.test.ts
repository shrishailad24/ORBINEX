import { describe, it, expect } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { atomicWriteFile, withFileLock } from './storage';

describe('ORBINEX GEE Storage — Atomic Write & File Lock Regression', () => {
  it('serializes concurrent atomicWriteFile calls under withFileLock without EPERM or data corruption', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orbinex-gee-storage-'));
    const target = path.join(tmpDir, 'shared-aois.json');
    try {
      await Promise.all(
        Array.from({ length: 12 }, (_, idx) =>
          withFileLock(target, async () => {
            await atomicWriteFile(target, JSON.stringify({ seq: idx }));
          }),
        ),
      );
      const raw = await fs.readFile(target, 'utf-8');
      const parsed = JSON.parse(raw) as { seq: number };
      expect(typeof parsed.seq).toBe('number');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
