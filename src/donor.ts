/** The name and link a donor chose to show. Both are public text typed by strangers. */
export interface Donor { name: string; url: string }

/** Tidy and check what a donor typed. Throws an error that is safe to show them. */
export function parseDonor(name: unknown, url: unknown): Donor {
  // \p{C} covers control characters and the invisible ones that can reorder text around them.
  const cleanName = String(name ?? '').normalize('NFC').replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim();
  const typed = String(url ?? '').trim();
  if ([...cleanName].length > 40) throw new Error('Use a name of 40 characters or fewer.');
  if (!typed) return { name: cleanName, url: '' };
  if (!cleanName) throw new Error('Add a name to go with your link.');
  let link: URL;
  try { link = new URL(/^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`); } catch { throw new Error('That link is not a web address.'); }
  if (!/^https?:$/.test(link.protocol) || link.username || link.password || !link.hostname.includes('.')) throw new Error('That link is not a web address.');
  if (link.href.length > 200) throw new Error('Use a link of 200 characters or fewer.');
  return { name: cleanName, url: link.href };
}
/** Donations with the same name and link count as one donor. */
export const donorKey = (d: Donor) => d.name ? `${d.name.toLowerCase()} ${d.url}` : '';
