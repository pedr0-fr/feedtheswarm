import { npubEncode, decode } from 'nostr-tools/nip19';

/**
 * Whoever can be paid, written as `platform:id`. The id is the one that never changes hands:
 * the numeric id on GitHub and X, the hex public key on Nostr. Handles are only for display.
 */
export type Platform = 'github' | 'nostr' | 'x';
export interface User { identity: string; handle: string }

export const platformName = { github: 'GitHub', nostr: 'Nostr', x: 'X' } as const;
const HANDLE = { github: /^[A-Za-z0-9-]{1,39}$/, x: /^\w{1,15}$/, nostr: /^[^\p{C}\p{Zl}\p{Zp}]{1,50}$/u };

export function makeUser(platform: unknown, id: unknown, handle: unknown): User {
  if (platform !== 'github' && platform !== 'nostr' && platform !== 'x') throw new Error(`unknown platform ${JSON.stringify(platform)}`);
  let key = String(id ?? '').trim();
  if (platform === 'nostr') {
    key = key.toLowerCase();
    if (key.startsWith('npub1')) { try { key = String(decode(key).data); } catch { throw new Error('unreadable npub'); } }
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('a nostr id must be an npub or a hex public key');
  } else if (!/^[1-9]\d{0,19}$/.test(key)) throw new Error(`a ${platform} id must be the account's numeric id`);
  const name = String(handle ?? '').trim().replace(/^@/, '') || (platform === 'nostr' ? `${npubEncode(key).slice(0, 12)}…` : '');
  if (!HANDLE[platform].test(name)) throw new Error(`invalid ${platform} handle ${JSON.stringify(name.slice(0, 60))}`);
  return { identity: `${platform}:${key}`, handle: name };
}

export const platformOf = (identity: string) => identity.slice(0, identity.indexOf(':')) as Platform;

export function profileUrl({ identity, handle }: User): string {
  const platform = platformOf(identity);
  if (platform === 'github') return `https://github.com/${handle}`;
  if (platform === 'x') return `https://x.com/${handle}`;
  return `https://njump.me/${npubEncode(identity.slice(6))}`;
}
