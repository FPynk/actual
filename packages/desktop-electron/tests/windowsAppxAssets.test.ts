import { cp } from 'node:fs/promises';

import { expect, test, vi } from 'vitest';

import { ensureWindowsAppxAssets } from '../windowsAppxAssets';

vi.mock('node:fs/promises', () => ({
  cp: vi.fn().mockResolvedValue(undefined),
}));

test('copies shared Windows packaging assets only once across architectures', async () => {
  await Promise.all([ensureWindowsAppxAssets(), ensureWindowsAppxAssets()]);
  await ensureWindowsAppxAssets();
  expect(cp).toHaveBeenCalledOnce();
  expect(cp).toHaveBeenCalledWith('./appx', './build/appx', {
    recursive: true,
  });
});
