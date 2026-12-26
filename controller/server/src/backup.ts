import { lstat } from 'node:fs/promises';

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Where an unusable file can go without overwriting an earlier backup: `<path>.bak`, or else
 * `<path>.bak.1`, `.bak.2` and so on.
 */
export async function backupPath(path: string): Promise<string> {
  let backup = `${path}.bak`;
  for (let number = 1; await exists(backup); number++) backup = `${path}.bak.${number}`;
  return backup;
}
