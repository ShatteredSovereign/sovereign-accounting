import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { describe, it } from 'node:test';
import { SaError } from '../../src/core/errors.ts';
import { GENERIC_HTTP_ERROR, httpErrorMessage, sendJson, shouldLogServerError } from '../../src/ui/security.ts';

function captureJson(payload: unknown): string {
  let body = '';
  const res = {
    writeHead(): void {},
    end(chunk: string): void {
      body = chunk;
    },
  };
  sendJson(res as unknown as ServerResponse, 400, payload);
  return body;
}

describe('UI JSON error boundary', () => {
  it('returns SaError text and hides unexpected stacks from the client', () => {
    assert.equal(httpErrorMessage(new SaError('INVALID_INPUT', 'lock needs a reason memo')), 'lock needs a reason memo');
    const thrown = new Error('disk exploded');
    thrown.stack = 'Error: disk exploded\n    at secretInternal (src/ui/server.ts:12:3)';
    assert.equal(httpErrorMessage(thrown), GENERIC_HTTP_ERROR);
    assert.equal(httpErrorMessage('boom'), GENERIC_HTTP_ERROR);
    assert.equal(shouldLogServerError(new SaError('INVALID_INPUT', 'bad date')), false);
    assert.equal(shouldLogServerError(thrown), true);
  });

  it('strips stack frames from JSON error bodies before they reach the client', () => {
    const leaked = captureJson({
      error: 'Error: disk exploded\n    at secretInternal (src/ui/server.ts:12:3)',
    });
    assert.equal(leaked, JSON.stringify({ error: GENERIC_HTTP_ERROR }));
    assert.doesNotMatch(leaked, /secretInternal|server\.ts/);
    const safe = captureJson({ error: 'lock needs a reason memo' });
    assert.equal(safe, JSON.stringify({ error: 'lock needs a reason memo' }));
    const manyNewlines = captureJson({ error: `${'\n'.repeat(2000)}lock needs a reason memo` });
    assert.equal(manyNewlines, JSON.stringify({ error: `${'\n'.repeat(2000)}lock needs a reason memo` }));
  });
});
