import path from 'node:path';

import { expect, test } from 'vitest';

import { resolveClientBuildAssetPath } from '../app-protocol';

test('only resolves assets within the static directory', () => {
  const build = path.resolve('client-build');
  expect(resolveClientBuildAssetPath(build, '/static/js/app.js')).toBe(
    path.join(build, 'static', 'js', 'app.js'),
  );
  for (const pathname of [
    '/paddleocr/models/model.onnx',
    '/static/../outside.js',
    '/static/%2e%2e%2foutside.js',
    '/static/%zz',
  ]) {
    expect(resolveClientBuildAssetPath(build, pathname)).toBeNull();
  }
});
