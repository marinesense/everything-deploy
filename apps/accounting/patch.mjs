/**
 * Points the upstream Accounting source at this server before it is built:
 *   node apps/accounting/patch.mjs <path to src/accounting>
 */
import { clientName, patchApp } from '../patch-lib.mjs';

const puterLink = "el('a', { href: 'https://developer.puter.com', target: '_blank', rel: 'noopener' }, ";
patchApp(process.argv[2], {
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
});
