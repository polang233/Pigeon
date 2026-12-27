// 失败归类：先信错误码，再看描述。描述里的“API key”“429 tokens”不能盖掉明确的原因
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFailure } from '../scripts/lib/failure.mjs';

test('错误码优先于描述里的常见词', () => {
  for (const [detail, code] of [
    [{ code: 403, message: 'Permission denied for this API key' }, 'permission'],
    ['403 Permission denied for this API key', 'permission'],
    [{ code: 'context_length_exceeded', message: 'Requested 429 tokens' }, 'too_long'],
    ['context_length_exceeded: 429 tokens over', 'too_long'],
    [{ code: 429, message: 'slow down' }, 'quota'],
    ['HTTP 429 Too Many Requests', 'quota'],
    ['unexpected status 401 Unauthorized', 'auth'],
    ['Error: 401', 'auth'],
    ['You are not logged in', 'auth'],
    [{ type: 'rate_limit_error', message: 'sign in to raise limits' }, 'quota'],
    ['read 429 tokens, then crashed', 'unknown'],
  ]) assert.equal(classifyFailure(detail).code, code, JSON.stringify(detail));
});
