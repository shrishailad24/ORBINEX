import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';

export const LOCAL_STORAGE_LIMITATION_NOTE =
  'Local JSON persistence under .cache/orbinex-data/ is ephemeral across Render restarts and redeployments. Production multi-instance persistence requires an external database (PostgreSQL/PostGIS) or attached persistent storage and object storage (S3/GCS).';

const globalForGeeLocks = globalThis as unknown as {
  orbinexGeeFileLocks?: Map<string, Promise<void>>;
};

function getLockMap(): Map<string, Promise<void>> {
  if (!globalForGeeLocks.orbinexGeeFileLocks) {
    globalForGeeLocks.orbinexGeeFileLocks = new Map<string, Promise<void>>();
  }
  return globalForGeeLocks.orbinexGeeFileLocks;
}

/**
 * Serializes read-modify-write operations on a target file path within the process
 * so concurrent API requests do not overwrite each other's updates.
 */
export async function withFileLock<T>(targetPath: string, task: () => Promise<T>): Promise<T> {
  const key = path.resolve(targetPath);
  const locks = getLockMap();
  const previous = locks.get(key) ?? Promise.resolve();

  let releaseCurrent!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });

  const chained = previous.catch(() => undefined).then(() => current);
  locks.set(key, chained);

  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    releaseCurrent();
    if (locks.get(key) === chained) {
      locks.delete(key);
    }
  }
}

/**
 * Writes content to a temporary sibling file and atomically renames it into place,
 * preventing partial/corrupt JSON files on interrupted writes.
 */
export async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(resolved)}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`,
  );
  try {
    await fs.writeFile(tmpPath, content, 'utf-8');
    await fs.rename(tmpPath, resolved);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}
