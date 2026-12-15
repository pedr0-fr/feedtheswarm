import { lookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';

// Node's default of 250 ms per address gives up on slow but working connections.
setDefaultAutoSelectFamilyAttemptTimeout(2500);

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) blocked.addSubnet(net, bits, 'ipv4');
// Only 2000::/3 is public IPv6. Inside it, refuse the ranges that can tunnel to IPv4 or are reserved.
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as const) blocked.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, 'ipv4');
  return family === 6 && publicV6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
}

/** Throws a message fit to show whoever typed the address. */
export function checkUrl(input: string): URL {
  let url: URL;
  try { url = new URL(input); } catch { throw new Error('That is not a valid web address.'); }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) throw new Error('The address must start with https:// and have no port or password.');
  if (isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.')) throw new Error('The address must use a public domain name.');
  return url;
}

/**
 * Download a page from an address a stranger may have typed in. It must not become a way to reach
 * our own network, so the connection itself only accepts public addresses and redirects are refused.
 */
export function fetchPublic(input: string, { maxBytes = 5_000_000, timeoutMs = 15_000 } = {}): Promise<string> {
  const url = checkUrl(input);
  return new Promise((resolve, reject) => {
    const req = request(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json, text/html', 'user-agent': 'node' },
      lookup(hostname, options, done) {
        lookup(hostname, { ...options, all: true }, (err, found) => {
          if (err) return done(err, '', 0);
          if (!found.length || !found.every((a) => isPublicAddress(a.address))) return done(new Error('that address is not on the public internet'), '', 0);
          if (options.all) (done as unknown as (e: null, a: typeof found) => void)(null, found);
          else done(null, found[0]!.address, found[0]!.family);
        });
      },
    }, (res) => {
      if (res.statusCode !== 200) { res.destroy(); return reject(new Error(`the endpoint answered HTTP ${res.statusCode}`)); }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) { res.destroy(); reject(new Error('the response is too large')); } else chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    });
    req.on('error', (err) => reject(err.name === 'TimeoutError' ? new Error('the endpoint took too long to answer') : err));
    req.end();
  });
}
