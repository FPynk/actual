import { cp } from 'node:fs/promises';

let assetCopy: Promise<void> | undefined;

export function ensureWindowsAppxAssets() {
  return (assetCopy ??= cp('./appx', './build/appx', { recursive: true }));
}
