/**
 * Points the upstream Time Tracking source ("Hourly") at this server before
 * it is built:
 *   node apps/time-tracking/patch.mjs <path to src/time-tracking>
 * The server runs it with PER_USER=1, so each person has their own timesheet.
 */
import { clientName, patchApp } from '../patch-lib.mjs';

const puterLink = "el('a', { href: 'https://developer.puter.com', target: '_blank', rel: 'noopener' }, 'Puter')";
patchApp(process.argv[2], {
  'index.html': [
    ['https://js.puter.com/v2/', `./${clientName}`],
    ['  <link rel="canonical" href="https://tt.puter.com/" />\n', ''],
  ],
  // Kept with the rest of the app for opening it without a connection.
  'public/sw.js': [["const SHELL = ['./', './index.html', ", `const SHELL = ['./', './index.html', './${clientName}', `]],
  'src/main.js': [
    // The stand-in sets window.puter once the server has said who is signed in.
    ['async function start() {\n', 'async function start() {\n  await window.__storageReady;\n'],
    ["'Could not reach Puter', 'The Puter SDK failed to load. Check your connection and try again.'", "'Could not reach the server', 'Check your connection and try again.'"],
    ['Something went wrong talking to your Puter cloud.', 'Something went wrong talking to the server.'],
  ],
  'src/views/auth.js': [
    ['Waiting for Puter…', 'Signing in…'],
    ['Your data lives in your own Puter cloud, not on our servers', 'Your data stays on your own server'],
    [`el('p.auth-note', {}, 'Free', el('span.dot-sep'), 'No ads', el('span.dot-sep'), 'Powered by ',\n      ${puterLink})`, `el('p.auth-note', {}, 'Based on an app by ', ${puterLink}, '.')`],
  ],
  'src/ui/onboarding.js': [['Stored in your own Puter account, never sold or shared.', 'Stored on your own server, visible only to you.']],
  'src/ui/shell.js': [["store.user?.username || 'Puter user'", "store.user?.username || 'User'"]],
  'src/lib/offline.js': [["'Offline: Puter is unreachable'", "'Offline: the server is unreachable'"]],
  'src/views/settings.js': [
    ['not synced to your Puter cloud yet', 'not synced to the server yet'],
    ['Your data stays safe in your Puter account.', 'Your data stays on the server.'],
    ["store.user?.username || 'Puter user'", "store.user?.username || 'User'"],
    ['Synced with your Puter cloud', 'Synced with the server'],
    ['Stored in your own Puter files and printed', 'Stored on the server and printed'],
    ['Save a snapshot to your Puter cloud right away', 'Save a snapshot to the server right away'],
    ['Saves a full snapshot into your Puter cloud when you open the app', 'Saves a full snapshot on the server when you open the app'],
    ['Hourly stores everything in your own Puter account.', 'Hourly stores everything on your own server, visible only to you.'],
    [`'Built with ', ${puterLink}, '.'`, `'Based on an app by ', ${puterLink}, '.'`],
  ],
});
