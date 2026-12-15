import { createHash, randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { verifyEvent, type Event } from 'nostr-tools/pure';
import { config } from './config.ts';
import { makeUser, platformName, type Platform, type User } from './identity.ts';
import * as pages from './pages.ts';
import { clearUser, cookieOptions, setUser } from './session.ts';

/** The ways to sign in that this site has keys for. Nostr needs none. */
export const signInWith: Platform[] = [...(config.github.id ? ['github' as const] : []), ...(config.x.id ? ['x' as const] : []), 'nostr'];

const token = () => randomBytes(32).toString('base64url');
const callback = (platform: Platform) => `${config.baseUrl}/auth/${platform}/callback`;

/** Trade the one-time code for a token, read who it belongs to, and forget the token. */
const whoIs = {
  async github(code: string): Promise<User> {
    const signal = AbortSignal.timeout(10_000);
    const res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST', signal, headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: config.github.id, client_secret: config.github.secret, code, redirect_uri: callback('github') }),
    });
    const { access_token } = await res.json() as { access_token?: string };
    if (!access_token) throw new Error('no access token');
    const me = await fetch('https://api.github.com/user', { signal, headers: { authorization: `Bearer ${access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'node' } });
    if (!me.ok) throw new Error(`profile: HTTP ${me.status}`);
    const { id, login } = await me.json() as { id: number; login: string };
    return makeUser('github', id, login);
  },
  async x(code: string, verifier: string): Promise<User> {
    const signal = AbortSignal.timeout(10_000);
    const res = await fetch('https://api.x.com/2/oauth2/token', {
      method: 'POST', signal,
      headers: { authorization: `Basic ${Buffer.from(`${config.x.id}:${config.x.secret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: callback('x'), code_verifier: verifier }),
    });
    const { access_token } = await res.json() as { access_token?: string };
    if (!access_token) throw new Error(`no access token, HTTP ${res.status}`);
    const me = await fetch('https://api.x.com/2/users/me', { signal, headers: { authorization: `Bearer ${access_token}` } });
    if (!me.ok) throw new Error(`profile: HTTP ${me.status}`);
    const { data } = await me.json() as { data: { id: string; username: string } };
    return makeUser('x', data.id, data.username);
  },
};

export function authRoutes({ testMode, home }: { testMode: boolean; home: (user: User) => string }) {
  const app = new Hono();
  const signIn = (c: Context, user: User) => { setUser(c, user); return home(user); };

  const start = (c: Context, platform: 'github' | 'x', authorize: string, params: Record<string, string>) => {
    const state = token(), verifier = token();
    setCookie(c, 'sign_in', `${platform}.${state}.${verifier}`, { ...cookieOptions, maxAge: 600 });
    const code_challenge = createHash('sha256').update(verifier).digest('base64url');
    return c.redirect(`${authorize}?${new URLSearchParams({ ...params, redirect_uri: callback(platform), state, ...(platform === 'x' && { code_challenge, code_challenge_method: 'S256' }) })}`);
  };
  const missing = (c: Context, platform: Platform) => c.html(pages.message('Sign-in is not set up', `Signing in with ${platformName[platform]} is not available yet.`), 503);

  app.get('/login/github', (c) => config.github.id ? start(c, 'github', 'https://github.com/login/oauth/authorize', { client_id: config.github.id, allow_signup: 'false' }) : missing(c, 'github'));
  app.get('/login/x', (c) => config.x.id ? start(c, 'x', 'https://x.com/i/oauth2/authorize', { response_type: 'code', client_id: config.x.id, scope: 'users.read tweet.read' }) : missing(c, 'x'));

  app.get('/auth/:platform{github|x}/callback', async (c) => {
    const platform = c.req.param('platform') as 'github' | 'x';
    const [from, state, verifier] = (getCookie(c, 'sign_in') ?? '').split('.');
    deleteCookie(c, 'sign_in', cookieOptions);
    const code = c.req.query('code');
    if (!code || !state || !verifier || from !== platform || state !== c.req.query('state')) return c.html(pages.message('Sign-in did not finish', 'Please start again from the withdraw page.'), 400);
    try { return c.redirect(signIn(c, await whoIs[platform](code, verifier))); }
    catch (err) {
      console.error(`${platform} sign-in:`, String(err));
      return c.html(pages.message(`${platformName[platform]} did not answer`, 'Please try signing in again.'), 502);
    }
  });

  // Nostr: the browser extension signs our one-time challenge. Nothing is published to any relay.
  app.get('/auth/nostr/challenge', (c) => {
    const challenge = token();
    setCookie(c, 'nostr_challenge', challenge, { ...cookieOptions, maxAge: 300 });
    c.header('Cache-Control', 'no-store');
    return c.json({ kind: 27235, content: 'Sign in to Feed the Swarm', tags: [['u', `${config.baseUrl}/auth/nostr`], ['method', 'POST'], ['challenge', challenge]] });
  });
  app.post('/auth/nostr', async (c) => {
    const challenge = getCookie(c, 'nostr_challenge');
    deleteCookie(c, 'nostr_challenge', cookieOptions);
    const { event, name } = await c.req.json().catch(() => ({})) as { event?: Event; name?: unknown };
    const tag = (key: string) => Array.isArray(event?.tags) ? event.tags.find((t) => Array.isArray(t) && t[0] === key)?.[1] : undefined;
    let valid = false;
    try {
      valid = !!challenge && !!event && event.kind === 27235 && tag('challenge') === challenge && tag('u') === `${config.baseUrl}/auth/nostr`
        && Math.abs(Date.now() / 1000 - event.created_at) < 600
        // A plain copy, so nothing in the request can claim to be verified already.
        && verifyEvent({ id: event.id, pubkey: event.pubkey, sig: event.sig, kind: event.kind, created_at: event.created_at, content: event.content, tags: event.tags });
    } catch { /* malformed */ }
    if (!valid) return c.json({ error: 'That signature was not accepted. Please try again.' }, 400);
    let user: User;
    try { user = makeUser('nostr', event!.pubkey, typeof name === 'string' ? name : ''); } catch { user = makeUser('nostr', event!.pubkey, ''); }
    return c.json({ next: signIn(c, user) });
  });

  app.post('/logout', (c) => { clearUser(c); return c.redirect('/', 303); });
  if (!config.production && testMode) {
    app.get('/dev-login', (c) => {
      const user = makeUser(c.req.query('platform') ?? 'github', c.req.query('id') ?? '1', c.req.query('handle') ?? 'dev');
      return c.redirect(signIn(c, user));
    });
  }
  return app;
}
