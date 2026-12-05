/**
 * Stands in for the Puter SDK: the parts of window.puter that the apps use,
 * backed by this site's own server (server.mjs). There is deliberately no
 * puter.ai, so apps that offer AI keep it hidden and nothing leaves the server.
 *
 * window.puter is set once the server has said who is signed in (or never, if
 * it cannot be reached: then window.__puterFailed is set). Code that looks for
 * it straight away awaits window.__storageReady first.
 */
(() => {
  const SIGNED_OUT = 'storage:signing-out';
  let user = null;
  let ready;
  window.__storageReady = new Promise((resolve) => { ready = resolve; });

  /** A fetch that never gets an answer throws a TypeError, which the app takes as being offline. */
  async function send(path, { body = '{}', headers = {}, signal } = {}) {
    const res = await fetch(`/api/${path}`, { method: 'POST', body, signal, cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-App-Storage': '1', ...headers } });
    if (res.ok) return res;
    const message = (await res.json().catch(() => null))?.error || `The server answered ${res.status}`;
    // The app keeps the change and tries again on these codes; on any other it
    // reports the record as refused.
    const code = res.status === 429 ? 'too_many_requests' : res.status >= 500 ? 'request_timeout' : `http_${res.status}`;
    throw Object.assign(new Error(message), { code, status: res.status });
  }

  /** send(), asking to sign in again when the session has ended. */
  async function call(path, options) {
    try {
      return await send(path, options);
    } catch (err) {
      if (err.status !== 401) throw err;
    }
    try {
      await signInAgain();
    } catch {
      throw Object.assign(new Error('Sign in to save your changes'), { code: 'request_timeout' });
    }
    return send(path, options);
  }
  const json = async (path, body) => (await call(path, { body: JSON.stringify(body) })).json();

  let again = null;
  function signInAgain() {
    again ||= (async () => {
      const before = user?.uuid;
      await askToSignIn('Your session has ended. Sign in again to continue.');
      if (before && user.uuid !== before) {
        // Someone else, or the books were restored: start over with the right copy.
        location.reload();
        await new Promise(() => {});
      }
    })().finally(() => { again = null; });
    return again;
  }

  let asking = null;
  function askToSignIn(intro = 'Use the account you were given for this app.') {
    asking ||= new Promise((resolve, reject) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'sign-in';
      dialog.setAttribute('aria-labelledby', 'sign-in-title');
      dialog.innerHTML = `
        <style>
          .sign-in { width: min(360px, calc(100vw - 32px)); box-sizing: border-box; margin: auto; padding: 24px; border: 1px solid #8884; border-radius: 12px; background: Canvas; color: CanvasText; font: 15px/1.45 system-ui, sans-serif; color-scheme: light dark; }
          :root[data-theme="light"] .sign-in { color-scheme: light; }
          :root[data-theme="dark"] .sign-in { color-scheme: dark; }
          .sign-in::backdrop { background: #0007; }
          .sign-in h2 { margin: 0 0 4px; font-size: 20px; }
          .sign-in p { margin: 0 0 16px; }
          .sign-in label { display: block; margin-bottom: 12px; font-weight: 600; }
          .sign-in input { display: block; width: 100%; box-sizing: border-box; margin-top: 4px; padding: 10px; border: 1px solid #8889; border-radius: 8px; font: inherit; font-weight: 400; font-size: 16px; background: Field; color: FieldText; }
          .sign-in [role="alert"] { color: light-dark(#b3261e, #ffb4ab); }
          .sign-in [role="alert"]:empty { display: none; }
          .sign-in div { display: flex; justify-content: flex-end; gap: 8px; }
          .sign-in button { padding: 9px 16px; border: 1px solid #8889; border-radius: 8px; background: none; color: inherit; font: inherit; cursor: pointer; }
          .sign-in button[type="submit"] { border-color: #17633f; background: #17633f; color: #fff; }
          .sign-in button:disabled { opacity: .6; }
        </style>
        <form>
          <h2 id="sign-in-title">Sign in</h2>
          <p></p>
          <label>Username<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
          <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
          <p role="alert"></p>
          <div><button type="button">Cancel</button><button type="submit">Sign in</button></div>
        </form>`;
      const form = dialog.querySelector('form');
      const alert = dialog.querySelector('[role="alert"]');
      const submit = dialog.querySelector('[type="submit"]');
      dialog.querySelector('p').textContent = intro;
      // Typing here must not set off the app's keyboard shortcuts.
      dialog.addEventListener('keydown', (e) => e.stopPropagation());
      dialog.querySelector('[type="button"]').addEventListener('click', () => dialog.close());
      dialog.addEventListener('close', () => {
        dialog.remove();
        if (dialog.returnValue === 'done') resolve(true);
        else reject(new Error('Sign-in was cancelled'));
      });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        alert.textContent = '';
        submit.disabled = true;
        try {
          const { username, password } = form.elements;
          user = await (await send('sign-in', { body: JSON.stringify({ username: username.value, password: password.value }) })).json();
          dialog.close('done');
        } catch (err) {
          alert.textContent = err.status ? err.message : 'Could not reach the server. Check your connection.';
          submit.disabled = false;
          form.elements.password.select();
        }
      });
      document.body.append(dialog);
      dialog.showModal();
    }).finally(() => { asking = null; });
    return asking;
  }

  const kv = {
    get: (key) => json('kv/get', { key }),
    set: (key, value, expireAt) => json('kv/set', { items: Array.isArray(key) ? key : [{ key, value, expireAt }] }),
    del: (...keys) => json('kv/del', { keys: keys.flat() }),
    incr: (key, amount = 1) => json('kv/incr', { key, amount }),
    list: ({ pattern = '', limit, cursor } = {}) => json('kv/list', { prefix: pattern.replace(/\*$/, ''), limit, cursor }),
  };

  const fs = {
    write: async (path, data, { dedupeName = false } = {}) => {
      const body = data instanceof Blob ? data : new Blob([data], { type: 'text/plain' });
      return (await call('files/write', { body, headers: { 'Content-Type': body.type || 'application/octet-stream', 'X-File-Path': encodeURIComponent(path), 'X-File-Dedupe': dedupeName ? '1' : '0' } })).json();
    },
    read: async (path) => {
      try {
        return await (await call('files/read', { body: JSON.stringify({ path }) })).blob();
      } catch (err) {
        // The code Puter gives a missing file, which the apps look for.
        if (err.status === 404) err.code = 'subject_does_not_exist';
        throw err;
      }
    },
    delete: (path) => json('files/delete', { path }),
    readdir: (path) => json('files/list', { path }),
  };

  const auth = {
    isSignedIn: () => !!user,
    getUser: async () => user,
    signIn: () => askToSignIn(),
    signOut: () => {
      // The app reloads the page straight after this, which can cut the
      // request off; the note makes the next page finish the job.
      localStorage.setItem(SIGNED_OUT, '1');
      user = null;
      send('sign-out').then(() => localStorage.removeItem(SIGNED_OUT)).catch(() => {});
    },
  };

  // The app asks isSignedIn() as soon as window.puter exists, so find out first.
  (async () => {
    try {
      await start();
    } finally {
      ready();
    }
  })();

  async function start() {
    const signal = AbortSignal.timeout(10000);
    try {
      if (localStorage.getItem(SIGNED_OUT)) {
        await send('sign-out', { signal });
        localStorage.removeItem(SIGNED_OUT);
      }
      user = await (await send('me', { signal })).json();
    } catch (err) {
      if (err.status !== 401) {
        window.__puterFailed = true;
        return;
      }
    }
    window.puter = { env: 'web', auth, kv, fs };
  }
})();
