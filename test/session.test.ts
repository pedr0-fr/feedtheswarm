import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hono } from 'hono';
import './helpers.ts';
import { getUser, setUser } from '../src/session.ts';

test('a sign-in lasts one hour', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const app = new Hono();
  app.get('/in', (c) => { setUser(c, { identity: 'github:1', handle: 'u1' }); return c.text(''); });
  app.get('/me', (c) => c.text(getUser(c)?.handle ?? 'nobody'));
  const set = (await app.request('/in')).headers.get('set-cookie')!;
  assert.match(set, /Max-Age=3600;/);
  const me = async () => (await app.request('/me', { headers: { cookie: set.split(';')[0]! } })).text();
  assert.equal(await me(), 'u1');
  t.mock.timers.tick(3_599_000);
  assert.equal(await me(), 'u1');
  t.mock.timers.tick(1_000);
  assert.equal(await me(), 'nobody');
  // A sign-in that claims to last longer than an hour is refused.
  t.mock.timers.setTime(1_800_000_000_000 - 1_000);
  assert.equal(await me(), 'nobody');
});
