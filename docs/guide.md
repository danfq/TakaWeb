# TakaWeb guide

Everything beyond the basics in the [README](../README.md): how TakaWeb fits together, how to configure and secure it, and how to work on it.

- [How it works](#how-it-works)
- [Configuration](#configuration)
- [Reaching MongoDB from other machines](#reaching-mongodb-from-other-machines)
- [The bridge](#the-bridge)
- [Read tokens](#read-tokens)
- [Running behind a reverse proxy](#running-behind-a-reverse-proxy)
- [Your account](#your-account)
- [Settings](#settings)
- [Importing from WakaTime](#importing-from-wakatime)
- [Moving between TakaWeb instances](#moving-between-takaweb-instances)
- [Backups](#backups)
- [Security](#security)
- [Operations](#operations)
- [Development](#development)
- [Releasing](#releasing)

## How it works

```
editors ──(TakaTime plugins)──▶ MongoDB ──(read-only)──▶ TakaWeb ──▶ your browser
   │                               ▲                       │
   └──(bridge, HTTPS)──▶ TakaWeb ──┘ (insert-only)    SQLite (data dir)
```

- **MongoDB** holds your TakaTime logs. Editors write to it directly, or through TakaWeb's [bridge](#the-bridge). TakaWeb reads it through a user that has the `read` role on the `takatime` database and nothing else. With the bridge on, it also adds logs through a second user that can do nothing but find and insert them.
- **SQLite** holds everything TakaWeb owns: the account, sessions, settings and imported history. It lives in the data directory (`/data` in the container, `./data` when run from source) and never touches MongoDB.
- **The dashboard** is rendered on the server, so it opens with your data already in place, then stays live over a server-sent event stream.

### Why MongoDB runs as a replica set

Live updates come from MongoDB change streams, which only exist on replica sets. The bundled `compose.yml` runs a single-node replica set for this, and the `mongo-init` service sets it up, along with TakaWeb's users, on every start.

If you point TakaWeb at a standalone MongoDB instead, it still works, but the dashboard only shows what was there when it loaded and says that live updates are off.

### Keeping up with lots of history

TakaWeb keeps your logs in memory and caches totals per day for each view, so new activity only updates the days it lands in instead of recounting your whole history. Edits and deletions in MongoDB are applied in place. On half a million logs, picking up a burst of new activity takes a few milliseconds.

## Configuration

`compose.yml` reads these from `.env`. `.env.example` lists them with comments.

| Variable                  | Default                 | Description                                                                                                              |
| :------------------------ | :---------------------- | :----------------------------------------------------------------------------------------------------------------------- |
| `MONGO_USERNAME`          | `takatime`              | Root user of the bundled MongoDB. Editors connect with it.                                                               |
| `MONGO_PASSWORD`          |                         | Its password. Required, only applied when the database is first created.                                                 |
| `MONGO_READONLY_USERNAME` | `takaweb`               | The read-only user TakaWeb connects with. Must differ from `MONGO_USERNAME`.                                             |
| `MONGO_READONLY_PASSWORD` |                         | Its password. Required, kept in sync on every start.                                                                     |
| `MONGO_WRITER_USERNAME`   | `takaweb-writer`        | The user the [bridge](#the-bridge) adds logs with. Must differ from both users above.                                    |
| `MONGO_WRITER_PASSWORD`   |                         | Its password. Setting it turns the bridge on, leaving it empty keeps it off. Kept in sync on every start.                |
| `MONGO_BIND`              | `127.0.0.1`             | Interface MongoDB is published on. Use `0.0.0.0` to reach it from other machines.                                        |
| `MONGO_PORT`              | `27017`                 | Port MongoDB listens and is published on.                                                                                |
| `MONGO_PUBLIC_HOST`       | `127.0.0.1`             | Host other machines reach MongoDB at. See [Reaching MongoDB from other machines](#reaching-mongodb-from-other-machines). |
| `MONGO_CACHE_GB`          | `0.25`                  | RAM MongoDB caches data in, in GB (at least `0.25`). Its own default takes half the host's RAM minus 1GB.                |
| `TAKAWEB_URL`             | `http://localhost:4321` | The address TakaWeb is served from. An `https://` address turns on secure cookies and HSTS.                              |
| `TAKAWEB_TRUSTED_PROXIES` | `0`                     | How many reverse proxies sit in front of TakaWeb. See [Running behind a reverse proxy](#running-behind-a-reverse-proxy). |
| `TAKAWEB_BIND`            | `127.0.0.1`             | Interface TakaWeb is published on.                                                                                       |
| `TAKAWEB_PORT`            | `4321`                  | Port TakaWeb is published on.                                                                                            |

When running the image or the server without Compose, two more apply:

| Variable           | Default | Description                                                                                               |
| :----------------- | :------ | :-------------------------------------------------------------------------------------------------------- |
| `MONGO_URI`        |         | Connection string for the TakaTime MongoDB, ideally as a read-only user.                                  |
| `MONGO_WRITER_URI` |         | Connection string for the bridge's writer. Leave it unset, or its password empty, to keep the bridge off. |
| `TAKAWEB_DATA_DIR` | `data`  | Where the SQLite database lives. The image sets it to `/data`, mount a volume there.                      |
| `HOST`, `PORT`     |         | Interface and port the server listens on. The image uses `0.0.0.0` and `4321`.                            |

## Reaching MongoDB from other machines

To log from editors on other machines:

1. Set `MONGO_BIND=0.0.0.0` so MongoDB is published beyond localhost.
2. Set `MONGO_PUBLIC_HOST` to the hostname or IP those machines use to reach this server.
3. Use that host in the connection string, and keep `directConnection=true` in it.

MongoDB hands clients the replica set member's address, which is why `MONGO_PUBLIC_HOST` has to be reachable from your editors. With `directConnection=true` they skip that step and connect straight to the host you gave them.

Only expose MongoDB on networks you trust, or behind a VPN. The [bridge](#the-bridge) avoids exposing it at all.

## The bridge

The bridge lets editors on any machine log to your TakaWeb over HTTPS, so MongoDB never has to be reachable from outside the server. Each device gets its own token, which can add logs and nothing else.

On the device, the editor's TakaTime plugin runs a small local gateway that stands in for MongoDB: the TakaTime uploader talks to it as usual, and it sends the logs on to TakaWeb's `/api/ingest` with the device's token. TakaWeb checks every log, skips ones it already stored, and adds the rest through a MongoDB user that can only find and insert logs. There is nothing extra to install: point the plugin at your TakaWeb with a token, and that is it.

### Turning it on

1. Set `MONGO_WRITER_PASSWORD` in `.env`. You can generate one with `openssl rand -hex 24`.
2. Restart: `docker compose up -d`. The `mongo-init` service creates the writer.
3. Finish the setup in the browser, if you have not yet. TakaWeb takes no logs until the admin account exists.

Clearing the password and restarting turns the bridge off again and removes the writer. To pause it without a restart, turn off **Accept device logs** under **Settings → Remote**. Devices keep their logs queued and send them once it is back on.

### Device tokens

Create a token for each device, on the server:

```sh
docker compose exec takaweb takaweb token create laptop
```

The token is shown once, and only a hash of it is kept, so store it right away. To see your devices and when each one last sent logs, or to cut one off:

```sh
docker compose exec takaweb takaweb token list
docker compose exec takaweb takaweb token revoke laptop
```

A revoked token stops working right away. When running from source, use `bun run takaweb token ...` instead.

You can also do all of this from **Settings → Remote → Device tokens**, which uses the same rules as the CLI. Creating a token there asks for your password.

#### After a lost device or session

A token keeps working after the session that created it ends, and after a password change. If a device goes missing or you think someone got into a session, revoke every token at once in one of these ways:

- **Settings → Account → Password**: turn on **Revoke every device token** while changing your password. This also signs out every other session.
- **Settings → Remote → Device tokens**: select **Revoke all**.
- On the server: `docker compose exec takaweb takaweb token revoke --all`.

Then create a new token for each editor you still use.

### Connecting an editor

On the device, add your TakaWeb address and the device's token to `~/.takatime.json`:

```json
{
  "TAKAWEB_URL": "https://taka.example.com",
  "TAKAWEB_TOKEN": "takaweb_..."
}
```

Plugins that support the bridge use it whenever both are set, instead of `MONGO_URI`. The [TakaTime extension for Zed](https://github.com/danfq/takatime-zed) supports it. The address has to use `https://`, except for `localhost` while developing.

### What gets stored

- **Invalid logs are dropped**, such as ones with a negative duration or a timestamp more than a year old or more than a day ahead. Dropping them, instead of refusing the whole upload, keeps one bad log from blocking the device's queue. TakaWeb notes each drop in its logs.
- **Retries are stored once.** A device that never heard back resends its logs later, and TakaWeb recognizes the ones it already has by their time, file, project, duration, editor and system.
- **Nothing is lost while TakaWeb is unreachable.** The uploader keeps logs in a queue on the device until TakaWeb takes them.

### Ingest API

For plugin authors, this is all a plugin and TakaWeb share:

```http
POST /api/ingest
Authorization: Bearer <device token>
Content-Type: application/json

{ "logs": [{ "name": "/path/to/file.ts", "project": "my-app", "timestamp": { "$date": "2026-12-10T12:00:00.000Z" }, "duration": 30, "date": "2026-12-10", "language": "TypeScript", "os": "darwin", "gitBranch": "main", "editor": "Zed" }] }
```

The body is relaxed [Extended JSON](https://www.mongodb.com/docs/manual/reference/mongodb-extended-json/), so timestamps keep their type. A request takes at most 1,000 logs and 1 MB.

| Status | Meaning                                                                                                 |
| :----- | :------------------------------------------------------------------------------------------------------ |
| `200`  | Done with every log: `{ "stored": 1, "duplicates": 0, "rejected": 0 }`. Remove them all from the queue. |
| `400`  | The body is not `{ "logs": [...] }` in valid JSON.                                                      |
| `401`  | Unknown or revoked token.                                                                               |
| `413`  | Too large, send fewer logs at once.                                                                     |
| `415`  | Not sent as `application/json`.                                                                         |
| `429`  | Too many requests or failed tokens, wait for `Retry-After` seconds.                                     |
| `503`  | The bridge is off or paused, setup is not finished, or MongoDB is unavailable.                          |

Anything other than a `200` means the batch was not taken, so keep the logs and send them again later. Any that were stored anyway count as duplicates then.

## Read tokens

Apps that show your stats outside the browser, such as a menu bar app, follow the same live stream as the dashboard with a read token instead of signing in. A read token can follow your stats and nothing else: it cannot send logs, change settings or open any other page. It works whether the bridge is on or off.

Create one on the server:

```sh
docker compose exec takaweb takaweb token create "menu bar" --read
```

Or from **Settings → Remote → Device tokens**, with **Read only** turned on. Read tokens are listed, revoked and counted against failed attempts just like device tokens, and **Revoke all** covers them too.

### Stream API

```http
GET /api/stream?tz=Europe/Lisbon
Authorization: Bearer <read token>
Accept: text/event-stream
```

The response is a [server-sent event](https://html.spec.whatwg.org/multipage/server-sent-events.html) stream. `tz` is an IANA timezone that decides where your days start, and defaults to UTC.

| Event      | Data                                                                                             |
| :--------- | :----------------------------------------------------------------------------------------------- |
| `snapshot` | Everything the dashboard shows, sent on connect and whenever it changes, at least once a minute. |
| `status`   | Whether TakaWeb can reach MongoDB, such as `{ "state": "ready" }`.                               |
| `settings` | Your display settings, sent on connect and whenever they change.                                 |

A `snapshot` holds `summary` (today, yesterday, streak and more, in seconds), `latest` (the most recent log, to tell whether you are coding right now) and `ranges`, with totals and breakdowns by project, language and editor for `today`, `week`, `month`, `year` and `all`. See `Snapshot` in [`src/lib/stats/types.ts`](../src/lib/stats/types.ts) for every field.

A `401` means the token is unknown, revoked or not a read token.

## Running behind a reverse proxy

Put TakaWeb behind a reverse proxy such as Caddy or nginx to serve it over HTTPS:

1. Proxy to `TAKAWEB_BIND:TAKAWEB_PORT`. Keep `TAKAWEB_BIND=127.0.0.1` when the proxy runs on the same machine.
2. Set `TAKAWEB_URL` to the public `https://` address.
3. Set `TAKAWEB_TRUSTED_PROXIES` to the number of proxies in front of TakaWeb, usually `1`.
4. Turn off response buffering for `/api/stream`, so live updates arrive right away. TakaWeb already sends `X-Accel-Buffering: no` for nginx.

`TAKAWEB_TRUSTED_PROXIES` tells TakaWeb to read the visitor's address from `X-Forwarded-For`, counting entries from the right, since anything to the left of what your proxies added is up to the visitor. Without it every visitor looks like your proxy, so one person's failed sign ins would lock everyone out, and the session list would only ever show the proxy's address. Leave it at `0` when TakaWeb is reached directly, or anyone could fake their address.

### Behind a CDN

A CDN such as Cloudflare is one more proxy in front of TakaWeb. Your reverse proxy has to do two things for it:

- **Trust the CDN's published ranges**, for example [Cloudflare's](https://www.cloudflare.com/ips/), and keep the visitor's address the CDN sends. Otherwise every visitor looks like the CDN.
- **Never pass on an `X-Forwarded-For` it got from anyone else.** Someone who finds your server's address can skip the CDN and send their own header, and if it reaches TakaWeb, they pick the address TakaWeb sees and get around every per-address limit.

How to set it up, and what to set `TAKAWEB_TRUSTED_PROXIES` to, depends on the reverse proxy:

| Reverse proxy | Setting                                                                                                                                                          | `TAKAWEB_TRUSTED_PROXIES` |
| :------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------ |
| Traefik       | `--entrypoints.https.forwardedHeaders.trustedIPs=<ranges>` on the entry point TakaWeb is served from                                                             | `2`                       |
| Caddy         | `trusted_proxies static <ranges>` in the global `servers` options                                                                                                | `2`                       |
| nginx         | `set_real_ip_from <range>;` for each range, `real_ip_header X-Forwarded-For;` and `real_ip_recursive on;`, then `proxy_set_header X-Forwarded-For $remote_addr;` | `1`                       |

Traefik and Caddy keep the header only on requests from the CDN, add the CDN's address to it, and replace it on any other request, so TakaWeb counts both proxies. nginx works out the visitor's address itself and passes on only that, so TakaWeb counts nginx alone.

> [!WARNING]
> Do not use nginx's usual `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` behind a CDN. It keeps whatever header a request came with, including one sent straight to your server.

To check it, sign in and open **Settings → Account → Sessions**: your session should show your own address, not one of the CDN's. The ranges change rarely, but they do change, so check them now and then.

If you would rather refuse requests that skip the CDN altogether, allow only the CDN's ranges on TakaWeb's route in your reverse proxy. Keep that to TakaWeb's route if the same proxy serves other sites that are not behind the CDN.

## Your account

TakaWeb has a single account, called `admin`.

### First start

With no account yet, the server prints a one-time setup token to its logs, and every page leads to `/setup`. The token works until it is used or the server restarts, and a restart prints a new one.

### Changing your password

Open **Settings → Account → Password**. You need your current password, and every other session is signed out once it changes.

### Forgotten password

A forgotten password can never be reset from the browser. Run this on the server instead, it asks for the new password twice:

```sh
docker compose exec takaweb takaweb reset-password
```

When running from source:

```sh
bun run takaweb reset-password
```

To pass the password from a script, pipe it in with `--stdin`:

```sh
printf '%s\n' "$NEW_PASSWORD" | docker compose exec -T takaweb takaweb reset-password --stdin
```

A reset signs out every session. It reads the database from `TAKAWEB_DATA_DIR`, so run it where the server runs.

### Two-factor authentication

**Settings → Account → Two-factor authentication → Set up** adds a second step to signing in: after your password, TakaWeb asks for a 6-digit code from an authenticator app, such as 1Password, Bitwarden, Google Authenticator or Aegis.

1. Enter your password.
2. Scan the QR code with your app, or type in the key shown below it.
3. Enter the code the app shows to confirm it works.

Every other session is signed out once it is on. Each code works only once, and codes from 30 seconds either side of now are accepted, to allow for clocks drifting apart. Turning it off takes your password and a current code.

If you lose your authenticator app, turn two-factor authentication off on the server, then set it up again from Settings:

```sh
docker compose exec takaweb takaweb disable-2fa
```

This keeps every session signed in. When running from source, use `bun run takaweb disable-2fa`.

### Sessions

Signing in keeps you signed in for 30 days, renewed as you use TakaWeb. **Settings → Account → Sessions → Manage** lists every browser that is signed in, with its address, browser and when it signed in. You can sign out any of them except the one you are using, or all others at once.

### Rate limits

To slow down password guessing and keep the server responsive, TakaWeb limits how often some things can happen. Limits reset after the time shown, and are kept in memory, so a restart clears them.

| What                            | Limit                                         |
| :------------------------------ | :-------------------------------------------- |
| Wrong passwords or setup tokens | 10 per address per 15 minutes                 |
| Wrong two-factor codes          | 10 per account per 15 minutes                 |
| Sign in attempts                | 30 per address and 300 overall per 15 minutes |
| Wrong current password          | 5 per session per 15 minutes                  |
| WakaTime lookups                | 10 per session per minute                     |
| Import batches                  | 600 per session per minute                    |
| Unknown device tokens           | 30 per address per 15 minutes                 |
| Bridge uploads                  | 120 per device per minute                     |
| Exports and removing imports    | 10 per session per minute                     |
| Other requests, like settings   | 300 per session per minute                    |

## Settings

Settings are stored with your account, so they follow you to every browser and device, and an open dashboard picks up changes made elsewhere right away. The page is rendered with them, so options like hidden private details apply before anything shows.

### Hiding private details

**Hide private details** is meant for screen sharing. It blurs project names, branches, files and the addresses in the session list. Filters stay out of the address bar too: instead of `?project=TakaWeb`, the URL carries an encrypted `?filter=…` that only your server can read. Links with a plain filter are rewritten before the page shows, and switching the setting off brings the readable form back.

The theme is the one exception: it stays with each browser, so every device can follow its own light or dark mode. Light and dark mode each have their own theme, picked from the palette menu: every one of TakaTime's dark themes has a light match, such as Dracula and Alucard, or Catppuccin and Catppuccin Latte.

## Importing from WakaTime

**Settings → Data → WakaTime → Import** walks you through it:

1. On WakaTime, export your **Heartbeats** from your account settings.
2. Choose the exported file. TakaWeb reads it in the background, in your browser, so even exports of hundreds of megabytes keep the page responsive.
3. Optionally, give it a WakaTime token from [wakatime.com/oauth](https://wakatime.com/oauth) to name editors and systems. Exports only refer to them by an internal ID, so without a token they show as Unknown. The token is used once and never stored.

Imported time is kept in TakaWeb's own database. Imports never write to your TakaTime database, so imported time only shows on TakaWeb. Importing the same export again changes nothing, overlapping exports can be imported in any order, and time both WakaTime and TakaTime tracked only counts once. You can remove everything you imported from the same place.

## Moving between TakaWeb instances

To move your history from one TakaWeb to another, for example from one on your laptop to one on a server, export it from one and import it into the other:

1. On the TakaWeb you are moving from, download an export from **Settings → Data → Export**. Any format works.
2. On the one you are moving to, open **Settings → Data → TakaWeb → Import** and choose that file. Archives are unpacked in your browser, and the file is read and sent in the background, so large exports keep the page responsive.
3. Optionally, switch on **Restore settings too** to bring your display and dashboard settings along. Whether devices may send logs through the bridge always stays as it is on the receiving instance.

Like WakaTime imports, the TakaTime logs in the export are kept in TakaWeb's own database, never in your TakaTime database, so they only show on TakaWeb. Logs the receiving TakaWeb already has in its TakaTime database are skipped, so importing an export of the same database adds nothing. Importing the same export again adds nothing either. Time the other TakaWeb imported from WakaTime comes along too, and shows under WakaTime.

**Settings → Data → TakaWeb** can remove every log an import brought in. Imported WakaTime time stays until you remove it under WakaTime.

## Backups

**Settings → Data → Export** downloads a backup in one of three formats:

- **JSON**: one file with your TakaTime logs, imported time and settings. Another TakaWeb can [import it](#moving-between-takaweb-instances).
- **ZIP** or **TAR.GZ**: the same JSON, plus a copy of TakaWeb's SQLite database and a short README.

The database copy is consistent even while TakaWeb is running, and leaves sessions out. It does include your password hash and two-factor secret, so keep backups as private as the server itself.

### Restoring

1. Stop TakaWeb: `docker compose stop takaweb`.
2. Copy `takaweb.db` from the archive into the data volume, replacing the one there.
3. Start it again: `docker compose start takaweb`.

Everyone signs in again afterwards. TakaTime logs live in MongoDB, so back them up and restore them with MongoDB's own tools, such as `mongodump` and `mongorestore`.

## Security

- **Passwords** are hashed with scrypt, and the cost is stored with each hash so it can be raised later.
- **Two-factor authentication** uses standard TOTP codes (RFC 6238). A sign in waiting for its code expires after 5 minutes or 5 wrong codes, and a code that was used once is never accepted again.
- **Sessions** are random tokens in an `HttpOnly`, `SameSite=Lax` cookie, marked `Secure` when served over HTTPS. Only a hash of each token is stored.
- **Device tokens** for the bridge are random, stored only as a hash, and can only add logs: they cannot sign in, read anything or change what is stored. The plugin's local gateway only sends them over HTTPS, never follows redirects, and refuses every MongoDB command except adding logs.
- **MongoDB users** are kept to what each part needs: TakaWeb reads through a user that can only read, and the bridge writes through one that can only find and insert logs. Neither can change or delete anything. TakaWeb's container never gets the root password, even on hosts that hand every service the whole `.env`.
- **Cross-site requests** are refused: forms must come from TakaWeb's own pages, and the import endpoints only take JSON.
- **Content Security Policy**: every page allows only the scripts and styles TakaWeb itself ships, by hash, and may not be framed.
- **Headers**: every response also carries `X-Frame-Options`, `X-Content-Type-Options`, a same-origin `Referrer-Policy`, cross-origin isolation headers and a `Permissions-Policy`, plus `Strict-Transport-Security` when served over HTTPS.

## Operations

- **Health**: `GET /api/health` answers `{"status":"ok"}` without signing in. The image's healthcheck uses it, through `scripts/healthcheck.mjs`. It only reports that TakaWeb is up: a MongoDB outage shows on the dashboard instead, since restarting TakaWeb would not fix it.
- **Shutting down**: on `SIGTERM` or `SIGINT` TakaWeb stops taking new requests, ends live streams so browsers reconnect, waits up to 5 seconds for requests in flight, then closes MongoDB and SQLite cleanly. `docker compose stop` takes well under a second.
- **Logs**: `docker compose logs -f takaweb`.

## Development

You need [Bun](https://bun.sh), Node.js 22.15 or newer, Docker, and optionally [just](https://github.com/casey/just).

```sh
just setup   # install dependencies and create .env with generated passwords
just dev     # start MongoDB and the dev server
```

`just` lists every recipe. Without it, the same steps are in the `justfile`.

| Command           | What it does                                       |
| :---------------- | :------------------------------------------------- |
| `bun run dev`     | Start the dev server                               |
| `bun run build`   | Build the server, the client and the `takaweb` CLI |
| `bun check`       | Typecheck and check formatting                     |
| `bun run test`    | Run the test suite                                 |
| `bun run fmt`     | Format everything with Prettier                    |
| `bun run takaweb` | Run the maintenance CLI from source                |
| `bun release`     | Cut a release, see [Releasing](#releasing)         |

The dev server has no Content Security Policy, Astro only applies it to builds. To try a production build locally, run `bun run build`, then `node dist/server/entry.mjs`.

### Project layout

| Path                   | What lives there                                        |
| :--------------------- | :------------------------------------------------------ |
| `src/pages`            | Pages and API routes                                    |
| `src/actions`          | Form and settings actions                               |
| `src/components`       | React components, `ui` holds the shadcn primitives      |
| `src/lib`              | Code shared by the server and the browser               |
| `src/lib/server`       | Server only: database, auth, imports, exports, shutdown |
| `src/lib/server/stats` | Loading logs from MongoDB and computing the dashboard   |
| `scripts`              | The `takaweb` CLI and the container healthcheck         |
| `tests`                | The test suite                                          |

### Tests

Tests run with Vitest against Astro's own Vite config. Each test file gets a fresh, temporary data directory, and none of them need MongoDB. The stats tests check the cached dashboard against a direct computation from every log, across timezones and daylight saving changes.

## Releasing

Cut a release from a clean `main` with:

```sh
bun release   # or: just release
```

It walks you through it:

1. Checks that your `main` matches GitHub's. It offers to pull when you are behind, to rebase when you have diverged, and pushes your own commits together with the release, so one push starts one workflow.
2. Runs [`@danfq/nextver`](https://www.npmjs.com/package/@danfq/nextver), which picks the next version from the Conventional Commits since the last release and writes the release notes. The very first release is 1.0.0.
3. Shows the new version and its notes, and offers to open the notes in your Git editor first, for example to fix a squashed pull request whose title is not a Conventional Commit. Then it asks before going on.
4. Commits the version as `chore: release vX.Y.Z`, tags it with the notes, and pushes both together.

The tag starts the **Release** workflow on GitHub. It checks the tag is on `main`, runs CI, publishes a GitHub release with the notes, and pushes a multi-arch image to `ghcr.io/danfq/takaweb`, tagged with the version and `latest`.

## Languages

TakaWeb is in English only for now, other languages are planned. Dates, times and numbers already follow your browser's language, and the time format can be set in settings.
