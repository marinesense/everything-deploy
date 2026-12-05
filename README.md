# everything-deploy

Coolify deployment of selected apps from [HeyPuter/everything](https://github.com/HeyPuter/everything).

| App | Address | Where its data is | Who sees what |
|---|---|---|---|
| Email | `email.marinesense.in` | Puter's cloud (frontend only, served by nginx) | |
| Accounting | `accounting.marinesense.in` | This server, `accounting-data` volume | Everyone shares one set of books |
| CRM | `crm.marinesense.in` | This server, `crm-data` volume | Everyone shares one pipeline |
| Time Tracking | `tt.marinesense.in` | This server, `time-tracking-data` volume | Each person sees only their own timesheet |

Email is built from upstream `main` at image build time (`UPSTREAM_REF` build arg); redeploy with force in Coolify to update it. To add another frontend-only app, copy the `email` block in `deploy/coolify/compose.yaml`.

## Apps that keep their data here

Accounting, CRM and Time Tracking are built by `deploy/coolify/Dockerfile.app` from a pinned upstream revision and run with a small server (`server/`, Node, no dependencies):

- `server/storage-client.js` takes the place of the Puter SDK in the page. It provides only what the apps use, and has **no AI**: CRM's AI assist stays hidden, so no record is sent to a model.
- `server/server.mjs` serves the app and its storage API; `server/store.mjs` keeps records, files, users and sessions in one SQLite file, `/data/<app>.db`.
- `apps/<app>/patch.mjs` points the app at them and removes the wording about Puter. It stops the build if the upstream source no longer matches.

The build also runs the app's own tests and the server's tests, and fails if the built app still loads anything from Puter.

Each app has its own users and passwords. With `PER_USER=1` (Time Tracking) each person's records and files are kept apart on the server; otherwise everyone who signs in works on the **same data**, with the same rights. If two people save the same record at the same time, the later save wins. The apps keep a copy of the data in each browser until that person signs out, so sign out on shared computers.

### First deployment of an app

1. If there are real records in the Puter version, back them up from its **Settings** *before* switching. Afterwards this address no longer reaches them.
2. In Coolify, set the first user as secrets: `ACCOUNTING_ADMIN_USER`/`ACCOUNTING_ADMIN_PASSWORD`, `CRM_ADMIN_USER`/`CRM_ADMIN_PASSWORD` or `TT_ADMIN_USER`/`TT_ADMIN_PASSWORD` (12 characters or more). They are only read while the app has no users, so remove them afterwards.
3. Check that the app's service has its domain on port 8080, and deploy.
4. Sign in, and restore from the file of step 1 if there is one.

### People

Run these on the server, with the container's name from `docker ps`:

```bash
docker exec -it <container> node cli.mjs add-user <name>
```

`users`, `set-password <name>` and `remove-user <name>` work the same way. Changing a password or removing someone signs them out everywhere. Ten failed sign-ins for a name block new sign-ins for it for 15 minutes. Removing someone from Time Tracking keeps their timesheet in the database, but adding the name again does not give it back: it belongs to the old account.

### Backups

The server saves a checked copy of the database every day in `/data/backups` and keeps the last 14. They are on the same disk as the data, so also copy them to another machine:

```bash
docker cp <container>:/data/backups ./<app>-backups
```

To go back to one, list them with `node cli.mjs snapshots`, then run `node cli.mjs restore <snapshot>` in the container (both through `docker exec -it`). It saves the current database first, and everyone has to sign in again. Users and passwords are not changed by a restore. In Time Tracking a restore puts back everyone's timesheets, not one person's.

### Updating an app

Change its `UPSTREAM_REF` in `deploy/coolify/compose.yaml` to a newer upstream commit and build. If the patch reports a mismatch, compare the named file and adjust the edit in `apps/<app>/patch.mjs`. Run the server's tests with `cd server && npm test` (Node 24 or later).

To add another app of this kind, write `apps/<app>/patch.mjs` (see the others) and copy the `crm` block in the compose file. Check first which parts of the Puter SDK it uses (`grep -rhoE "puter\.[a-z]+(\.[a-zA-Z]+)?" src`): the stand-in offers `auth`, `kv` and `fs` (`read`, `write`, `delete`, `readdir`) only.
