# everything-deploy

Coolify deployment of selected apps from [HeyPuter/everything](https://github.com/HeyPuter/everything).

| App | Address | Where its data is |
|---|---|---|
| Email | `email.marinesense.in` | Puter's cloud (frontend only, served by nginx) |
| Accounting | `accounting.marinesense.in` | This server, in the `accounting-data` volume |

Email is built from upstream `main` at image build time (`UPSTREAM_REF` build arg); redeploy with force in Coolify to update it. To add another frontend-only app, copy the `email` block in `deploy/coolify/compose.yaml`.

## Accounting

`deploy/coolify/Dockerfile.accounting` builds the upstream app at a pinned revision and runs it with a small server (`accounting/`, Node, no dependencies):

- `storage-client.js` takes the place of the Puter SDK in the page. It provides only what the app uses.
- `server.mjs` serves the app and its storage API; `store.mjs` keeps records, attachments, users and sessions in one SQLite file, `/data/accounting.db`.
- `patch-app.mjs` points the app at them and removes the wording about Puter. It stops the build if the upstream source no longer matches.

Everyone who signs in works on the **same books**, with the same rights. If two people save the same record at the same time, the later save wins. The app keeps a copy of the books in each browser until that person signs out, so sign out on shared computers.

### First deployment

1. If there are real records in the Puter version, open **Settings > Data > Download backup** there *before* switching. Afterwards this address no longer reaches them. The file leaves out attachments: download those one by one.
2. In Coolify, set `ACCOUNTING_ADMIN_USER` and `ACCOUNTING_ADMIN_PASSWORD` (12 characters or more) as secrets. They create the first user and are only read while there are none, so remove them afterwards.
3. Check that the domain of the `accounting` service goes to port 8080 (it was 80), and deploy.
4. Sign in and set up the company, or use **Settings > Data > Restore from backup** with the file from step 1.

### People

Run these on the server, with the container's name from `docker ps`:

```bash
docker exec -it <container> node cli.mjs add-user <name>
```

`users`, `set-password <name>` and `remove-user <name>` work the same way. Changing a password or removing someone signs them out everywhere. Ten failed sign-ins for a name block new sign-ins for it for 15 minutes.

### Backups

The server saves a checked copy of the database every day in `/data/backups` and keeps the last 14. They are on the same disk as the books, so also copy them to another machine:

```bash
docker cp <container>:/data/backups ./accounting-backups
```

To go back to one, list them with `node cli.mjs snapshots`, then run `node cli.mjs restore <snapshot>` in the container (both through `docker exec -it`). It saves the current books first, and everyone has to sign in again. Users and passwords are not changed by a restore.

### Updating the app

Change `UPSTREAM_REF` in `Dockerfile.accounting` to a newer upstream commit and build. If `patch-app.mjs` reports a mismatch, compare the named file and adjust the edit. Run the server's tests with `cd accounting && npm test` (Node 24 or later).
