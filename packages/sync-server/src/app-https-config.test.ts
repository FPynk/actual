import { fileURLToPath } from 'node:url';

import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { handlers, parseHTTPSConfig } from './app';

it('rejects malformed finance JSON without logging private note contents', async () => {
  const previousEnvironment = handlers.get('env');
  handlers.set('env', 'production');
  const log = vi.spyOn(console, 'error').mockReturnValue(undefined);
  try {
    const response = await request(handlers)
      .post('/finance/categorize')
      .set('Content-Type', 'application/json')
      .send('{"notes":"private-note-sentinel"');
    expect(response.status).toBe(400);
    expect(JSON.stringify(log.mock.calls)).not.toContain(
      'private-note-sentinel',
    );
    expect(JSON.stringify(response.body)).not.toContain(
      'private-note-sentinel',
    );
    expect(response.text).not.toContain('private-note-sentinel');
  } finally {
    log.mockRestore();
    handlers.set('env', previousEnvironment);
  }
});

describe('parseHTTPSConfig', () => {
  it('converts escaped newlines in PEM values to real newlines', () => {
    const key =
      '-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkq\\n-----END PRIVATE KEY-----';
    const cert =
      '-----BEGIN CERTIFICATE-----\\nMIIDazCCAlOgAwIBAgIU\\n-----END CERTIFICATE-----';

    expect(parseHTTPSConfig(key)).toBe(
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\n-----END PRIVATE KEY-----',
    );
    expect(parseHTTPSConfig(cert)).toBe(
      '-----BEGIN CERTIFICATE-----\nMIIDazCCAlOgAwIBAgIU\n-----END CERTIFICATE-----',
    );
  });

  it('leaves PEM values that already contain newlines unchanged', () => {
    const cert =
      '-----BEGIN CERTIFICATE-----\nMIIDazCCAlOgAwIBAgIU\n-----END CERTIFICATE-----';

    expect(parseHTTPSConfig(cert)).toBe(cert);
  });

  it('still reads the value from a file path', () => {
    const filePath = fileURLToPath(new URL('../package.json', import.meta.url));

    expect(parseHTTPSConfig(filePath)).toBeInstanceOf(Buffer);
  });
});
