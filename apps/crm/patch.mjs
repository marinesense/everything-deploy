/**
 * Points the upstream CRM source at this server before it is built:
 *   node apps/crm/patch.mjs <path to src/crm>
 * The stand-in for the Puter SDK has no AI, so the app keeps AI assist hidden
 * and no record is ever sent to a model.
 */
import { clientName, patchApp } from '../patch-lib.mjs';

const puterLink = "el('a', { href: 'https://developer.puter.com', target: '_blank', rel: 'noopener' }, 'Puter')";
patchApp(process.argv[2], {
  'index.html': [
    ['https://js.puter.com/v2/', `./${clientName}`],
    ['Private, fast, on your own Puter cloud.', 'Kept on your own server.'],
    ['  <link rel="canonical" href="https://crm.puter.com/" />\n', ''],
  ],
  'public/manifest.json': [['Private, fast, on your own Puter cloud.', 'Kept on your own server.']],
  // Kept with the rest of the app for opening it without a connection.
  'public/sw.js': [["  './favicon.ico',\n", `  './favicon.ico',\n  './${clientName}',\n`]],
  'src/main.js': [
    // The stand-in sets window.puter once the server has said who is signed in.
    ['async function start() {\n', 'async function start() {\n  await window.__storageReady;\n'],
    ['Couldn’t reach Puter', 'Couldn’t reach the server'],
    ['The Puter SDK failed to load. Check your connection and try again.', 'Check your connection and try again.'],
    ['Something went wrong talking to your Puter cloud.', 'Something went wrong talking to the server.'],
  ],
  'src/views/auth.js': [
    ['Waiting for Puter…', 'Signing in…'],
    ['Your data lives in your own Puter cloud, not on our servers', 'Your data stays on your own server'],
    [`el('p.auth-note', {}, 'Free • No ads • Powered by ',\n      ${puterLink})`, `el('p.auth-note', {}, 'Based on an app by ', ${puterLink.replace("'Puter')", "'Puter'), '.'")})`],
  ],
  'src/ui/onboarding.js': [
    ['Your pipeline, your cloud', 'Your pipeline'],
    ['Stored in your own Puter account, never sold or shared.', 'Stored on your own server.'],
  ],
  'src/ui/shell.js': [["store.user?.username || 'Puter user'", "store.user?.username || 'User'"]],
  'src/ui/offline.js': [
    ['Everything is in your Puter cloud.', 'Everything is saved on the server.'],
    ['will go to your Puter cloud as soon as it answers', 'will go to the server as soon as it answers'],
    ['Most go to your Puter cloud as soon as it answers', 'Most go to the server as soon as it answers'],
    ['reach your cloud', 'reach the server', 2],
    ['the version in your cloud', 'the version on the server'],
    ['taken from your cloud', 'taken from the server'],
  ],
  'src/ui/attachments.js': [
    ['the file itself is removed from your Puter cloud when that runs out', 'the file itself is removed from the server when that runs out'],
    ['kept with the record in your own Puter cloud.', 'kept with the record on your own server.'],
  ],
  'src/views/settings.js': [
    ['Your data stays safe in your Puter account and will be here when you sign back in.', 'Your data stays on the server and will be here when you sign back in.'],
    ['This Puter session doesn’t offer AI, so the assist buttons stay hidden.', 'AI assist is off on this server, so no record is sent to a model.'],
    ['is removed from your Puter account.', 'is removed from the server.'],
    ['Everything is in your Puter cloud. Changes made offline wait here until it answers.', 'Everything is saved on the server. Changes made offline wait here until it answers.'],
    ['Backed up to your Puter cloud', 'Backed up to the server'],
    ["store.user?.username || 'Puter user'", "store.user?.username || 'User'"],
    ['Signed in with Puter', 'Signed in'],
    ["'Your data stays in your Puter account'", "'Your data stays on the server'"],
    ['then they go to your Puter cloud.', 'then they go to the server.'],
    ['is already in your cloud;', 'is already on the server;'],
    ['kept in a backups folder in your own Puter cloud', 'kept in a backups folder on the server'],
  ],
});
