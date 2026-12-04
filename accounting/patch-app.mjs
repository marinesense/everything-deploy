/**
 * Points the upstream Accounting source at this server before it is built:
 *   node patch-app.mjs <path to src/accounting>
 * The upstream revision is pinned, so every replacement has to match exactly
 * once; after changing the revision, a failure here says what to look at.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const app = process.argv[2];
const client = readFileSync(new URL('./storage-client.js', import.meta.url));
const clientName = `storage-client.${createHash('sha256').update(client).digest('hex').slice(0, 10)}.js`;

const puterLink = "el('a', { href: 'https://developer.puter.com', target: '_blank', rel: 'noopener' }, ";
const edits = {
  'index.html': [
    ['https://js.puter.com/v2/', `./${clientName}`],
    [', stored in your own Puter cloud.', '.'],
    ['  <link rel="canonical" href="https://accounting.puter.com/" />\n', ''],
  ],
  // Kept with the rest of the app for opening it without a connection.
  'vite.config.js': [["const shell = ['./', ", `const shell = ['./', './${clientName}', `]],
  'src/lib/puter.js': [['Could not load Puter. Check your connection and try again.', 'Check your connection and try again.']],
  'src/main.js': [
    ["bootView('Connecting to Puter')", "bootView('Connecting')"],
    ['Could not reach Puter', 'Could not reach the server'],
    ['could not be saved to your Puter account, perhaps', 'could not be saved, perhaps'],
    ['could not be saved to your Puter account (', 'could not be saved ('],
  ],
  'src/views/auth.js': [
    ['and financial reports, in your own Puter cloud.', 'and financial reports.'],
    ['Your data stays in your account', 'Your data stays on your own server'],
  ],
  'src/ui/shell.js': [
    ['Your books are stored in your own ', 'Your books are stored on your own server. Based on an app by '],
    ["' account. Powered by Puter.'", "'.'"],
    ['could not be saved to your Puter account.', 'could not be saved.'],
  ],
  'src/views/settings.js': [
    [`'Your own Puter account. ', ${puterLink}'Powered by Puter')`, "'Your own server'"],
    // Files saved this way could not be opened again from the app. The server
    // saves its own daily copies.
    [/          el\('button\.btn', \{ type: 'button', onclick: async \(\) => \{\n            try \{\n              const path = `backups\/[\s\S]*?'Save backup to Puter'\),\n/, ''],
  ],
};

for (const [name, list] of Object.entries(edits)) {
  const file = join(app, name);
  let text = readFileSync(file, 'utf8');
  for (const [from, to] of list) {
    const found = typeof from === 'string' ? text.split(from).length - 1 : (text.match(new RegExp(from, 'g')) || []).length;
    if (found !== 1) throw new Error(`${name}: expected one match, found ${found}, for ${from}`);
    text = text.replace(from, () => to);
  }
  writeFileSync(file, text);
}
writeFileSync(join(app, 'public', clientName), client);
console.log(`Patched ${app} to use ${clientName}`);
