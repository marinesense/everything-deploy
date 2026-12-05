/**
 * Shared by apps/<app>/patch.mjs, which point an upstream app's source at
 * this server before it is built. The upstream revision is pinned, so every
 * replacement has to match the number of times given (once, unless a count
 * is given as a third item); after changing the revision, a failure here
 * says what to look at.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const client = readFileSync(new URL('../server/storage-client.js', import.meta.url));
/** The stand-in for the Puter SDK, named after its content so caches never serve an old one. */
export const clientName = `storage-client.${createHash('sha256').update(client).digest('hex').slice(0, 10)}.js`;

/** `edits` maps a file of the app to a list of [from, to] or [from, to, count]. */
export function patchApp(app, edits) {
  for (const [name, list] of Object.entries(edits)) {
    const file = join(app, name);
    let text = readFileSync(file, 'utf8');
    for (const [from, to, count = 1] of list) {
      const found = typeof from === 'string' ? text.split(from).length - 1 : (text.match(new RegExp(from, 'g')) || []).length;
      if (found !== count) throw new Error(`${name}: expected ${count} match(es), found ${found}, for ${from}`);
      text = typeof from === 'string' ? text.replaceAll(from, () => to) : text.replace(new RegExp(from, 'g'), () => to);
    }
    writeFileSync(file, text);
  }
  writeFileSync(join(app, 'public', clientName), client);
  console.log(`Patched ${app} to use ${clientName}`);
}
