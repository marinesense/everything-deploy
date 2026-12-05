/** Administration from inside the container: node cli.mjs <command> */
import { createInterface } from 'node:readline';
import { basename, join } from 'node:path';
import { openStore } from './store.mjs';

const USAGE = `Usage: node cli.mjs <command>
  users                  list the people who can sign in
  add-user <name>        add one (asks for a password)
  set-password <name>    change a password and sign that person out everywhere
  remove-user <name>     remove one
  snapshots              list the saved copies of the database
  snapshot               save a copy now
  restore <snapshot>     replace all records and files with a saved copy`;

function ask(question, { hidden = false } = {}) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  return new Promise((resolve) => {
    rl.question(question, (answer) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer); });
    if (hidden) rl._writeToOutput = () => {};
  });
}

const [command, name] = process.argv.slice(2);
const needsName = ['add-user', 'set-password', 'remove-user', 'restore'].includes(command);
if (!command || (needsName && !name)) { console.error(USAGE); process.exit(1); }

const store = openStore(process.env.DATA_DIR || '/data', { name: process.env.APP_ID || 'accounting' });
try {
  switch (command) {
    case 'users': console.log(store.users.list().join('\n') || 'Nobody yet'); break;
    case 'add-user': await store.users.add(name, await ask('Password: ', { hidden: true })); console.log(`Added ${name}`); break;
    case 'set-password': await store.users.setPassword(name, await ask('New password: ', { hidden: true })); console.log(`Changed the password of ${name}`); break;
    case 'remove-user': store.users.remove(name); console.log(`Removed ${name}`); break;
    case 'snapshots': console.log(store.snapshots.list().join('\n') || 'None yet'); break;
    case 'snapshot': console.log(`Saved ${store.snapshots.create(new Date().toISOString().replace(/[:.]/g, '-'))}`); break;
    case 'restore': {
      if ((await ask(`Replace all records and files with ${basename(name)}? Type RESTORE to go ahead: `)) !== 'RESTORE') { console.log('Nothing was changed'); break; }
      const before = store.snapshots.restore(join(store.snapshots.dir, basename(name)));
      console.log(`Restored. The database as it was is in ${before}. Everyone has to sign in again.`);
      break;
    }
    default: console.error(USAGE); process.exitCode = 1;
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  store.close();
}
