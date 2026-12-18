# Roadmap

What is planned for TakaWeb, starting with the next milestone. Items are checked off as they land on `main`.

- [Next: remote bridge](#next-remote-bridge)
  - [Why](#why)
  - [How it works](#how-it-works)
  - [Security model](#security-model)
  - [1. Wire protocol](#1-wire-protocol)
  - [2. Local gateway](#2-local-gateway)
  - [3. Ingest on TakaWeb](#3-ingest-on-takaweb)
  - [4. Editor integration](#4-editor-integration)
  - [5. Release and verification](#5-release-and-verification)
- [Deployment checklist](#deployment-checklist)
- [Later](#later)

## Next: remote bridge

Log coding time from editors on any machine to your own TakaWeb instance, over HTTPS, without exposing MongoDB.

### Why

Today, editors on other machines can only log by connecting straight to MongoDB. That means publishing the database port, handing every editor the root credentials, and keeping the port reachable through firewalls and VPNs. It also rules out instances behind an HTTP-only proxy or CDN, since those never carry raw MongoDB traffic.

The bridge replaces that with a single HTTPS endpoint on TakaWeb and a revocable token per device. MongoDB stays on the server's loopback interface.

### How it works

```
editor ──▶ taka-upload ──(mongo wire)──▶ gateway in the plugin (127.0.0.1)
                                              │
                                              │ HTTPS, device token
                                              ▼
                              TakaWeb /api/ingest ──(insert-only user)──▶ MongoDB
```

TakaTime's `taka-upload` binary only speaks the MongoDB wire protocol, and it is used as is. A small gateway inside the editor plugin answers it on loopback as if it were MongoDB, then forwards its inserts to TakaWeb over HTTPS. Users only point the plugin at their TakaWeb with a token, there is nothing else to install.

Each side owns its half and they only share the [ingest API](docs/guide.md#ingest-api): the gateway, its tests and the wire recordings live in the plugin that runs them, and TakaWeb holds the endpoint, tokens and writer.

What `taka-upload` does is small and predictable, which keeps the gateway small too:

1. Connects and runs the handshake (`hello`, sent as a legacy `OP_QUERY` first, then over `OP_MSG`).
2. Pings the server.
3. Runs `insertMany` on `takatime.logs`.

Entries are saved to a local offline queue first and only removed once the insert succeeds, so a failed upload is retried on the next run. The queue drains in batches of 50, each over its own connection. `taka-upload` exits with 0 either way, so the reply to its insert is the only thing that decides whether an entry stays queued.

A retried entry is read back from the queue and gets a new `_id` every time, so TakaWeb has to recognize entries it already stored by their content instead.

### Security model

- **MongoDB is never exposed.** It keeps listening on loopback only, and the bridge works through any HTTPS proxy or CDN.
- **Tokens can only add logs.** A device token cannot read, change or delete anything, and cannot sign in to the dashboard.
- **Least privilege on the server.** TakaWeb writes through a dedicated user that can only find and insert logs in `takatime.logs`. Reads keep using the existing read-only user, and the root user is never used by TakaWeb.
- **Per device and revocable.** Each editor machine gets its own token, stored only as a hash, so one lost laptop can be cut off without touching the others.
- **Narrow surface.** The gateway answers only the commands listed above and refuses everything else.

### 1. Wire protocol

Decoding and encoding the MongoDB messages `taka-upload` sends, tested against real recorded traffic. This lives in the TakaTime extension for Zed, under `takatime-ls`.

- [x] Finish the decoder: message header, `OP_QUERY`, `OP_MSG` (kind 0 and kind 1 sections, optional checksum) and `OP_REPLY`. Anything else is kept raw.
- [x] Fix the `Header.opCode` type, which currently refers to the whole `OP` object instead of one of its values.
- [x] Add encoders for the replies the gateway sends back (`OP_REPLY` for the legacy handshake, `OP_MSG` for everything after).
- [x] Complete the wire recorder (now `bun run wire:record`): start a throwaway MongoDB on `127.0.0.1:27018`, always remove it on exit, and wait until it answers a ping.
- [x] Add `scripts/wire/scenarios.ts` and a recording proxy that runs `taka-upload` through typical cases (a first upload, a drained offline queue, more than one batch, a refused insert) and saves the traffic to `tests/fixtures/wire`.
- [x] Unit tests for decoding and encoding, driven by those fixtures.

### 2. Local gateway

A loopback listener that stands in for MongoDB and forwards inserts to TakaWeb, run by the editor plugin.

- [x] Listen on `127.0.0.1` only, on a random free port by default.
- [x] Answer the handshake as a standalone server: `hello` and `isMaster`, advertising wire versions the bundled driver accepts and no compression, authentication, or `topologyVersion` (so the driver never starts streaming monitoring).
- [x] Answer `ping`, `buildInfo` and `endSessions`.
- [x] Accept `insert` on `takatime.logs` only and forward the documents to TakaWeb in one request.
- [x] Refuse every other command and namespace with `ok: 0`, and credentials with a clear message.
- [x] When TakaWeb is unreachable or refuses the batch, reply with an error, so `taka-upload` keeps the entries in its offline queue.
- [x] Send batches to `/api/ingest` over HTTPS (plain HTTP only on loopback), without following redirects, and drop the meaningless `_id`.
- [x] Tests covering the full exchange with the Node.js driver and the real `taka-upload`, including failure cases.
- [x] Move the gateway, its tests and the wire recordings into the TakaTime extension for Zed, which runs it, so neither side needs a shared package. TakaWeb keeps only the server side and documents the ingest API.

### 3. Ingest on TakaWeb

The server side: a writer user, device tokens and the endpoint the gateway talks to.

- [x] **Writer user**: `mongo-init` creates and syncs a user with a custom role allowing only `find` and `insert` on `takatime.logs`, from a new `MONGO_WRITER_USERNAME` and `MONGO_WRITER_PASSWORD`. It is left out, or removed again, while the password is empty.
- [x] An index on `timestamp`, so finding entries that are already stored stays fast.
- [x] Pass TakaWeb a separate writer connection string, keeping the read-only one for everything else.
- [x] **Device tokens**: a migration for a `device_token` table (name, token hash, created, last used). Revoking a token deletes it.
- [x] `takaweb token create`, `takaweb token list` and `takaweb token revoke` in the maintenance CLI. A new token is shown once and never stored in plain text.
- [x] Manage device tokens from **Settings → Remote** too, with when each one was created and last used. It shares the CLI's rules, and revoking asks for confirmation first.
- [x] **Endpoint**: `POST /api/ingest`, authenticated with `Authorization: Bearer <token>`, taking `{ "logs": [...] }` as relaxed Extended JSON.
- [x] Exempt only this route from the session redirect and cross-site form checks. It accepts JSON only and never reads cookies.
- [x] Limit the body size and the number of documents per request.
- [x] Validate every document: known fields only, expected types, length limits on strings, a sane duration and a timestamp that is neither far in the past nor in the future.
- [x] Drop invalid entries instead of refusing the whole batch. `taka-upload` resends a refused batch, oldest entries first, so one bad entry would otherwise block its queue for good.
- [x] Answer `{ "stored": n, "duplicates": n, "rejected": n }` once done with a batch, so every entry leaves the queue. Anything other than a 200 keeps the batch queued.
- [x] Skip entries that are already stored, matched by their content (timestamp, file, project, duration, editor and system), so retries are safe. Their `_id` changes on every retry, so it cannot be used for this. Batches are stored one at a time, so the same batch sent twice at once is still stored once.
- [x] Rate limit per token, and failed authentication per address.
- [x] Take no logs until the admin account exists, and pause ingest from **Settings → Remote** with **Accept device logs**. Both answer `503`, so devices keep their logs queued.
- [x] Update the last used time of the token.
- [x] Tests for authentication, validation, duplicates, limits, revoked tokens and paused ingest.
- [x] Checked end to end against a real MongoDB: the writer can find and insert logs and nothing else, and `taka-upload` uploads through the gateway, keeps its queue on a wrong token and is never stored twice.

Live updates need no changes: new logs reach the dashboard through the existing change stream.

### 4. Editor integration

Starting with Zed, through the TakaTime extension's language server.

- [x] Read `TAKAWEB_URL` and `TAKAWEB_TOKEN` from `~/.takatime.json`, next to the existing `MONGO_URI`. Other TakaTime plugins ignore the extra keys.
- [x] When both are set, start the gateway alongside the language server and pass `taka-upload` `-uri mongodb://127.0.0.1:<port>/?directConnection=true`.
- [x] Fall back to `MONGO_URI` when the bridge is not configured, so direct connections keep working.
- [x] Restrict `~/.takatime.json` to the current user (`0600`) once it holds a token.
- [x] Check the connection on startup with an empty upload to `/api/ingest`, which checks the token too, and show a clear message when the token is rejected.
- [x] Wait for the last upload when Zed closes, since the gateway lives in the language server.
- [x] Document the setup in the extension's README.
- [x] Checked end to end: the built language server, driven like Zed, logs an edit through the gateway and TakaWeb into MongoDB.

### 5. Release and verification

- [x] Update the README and guide: TakaWeb now writes to MongoDB, through the writer user and only through `/api/ingest`. Add a "Connect an editor through TakaWeb" section, and cover tokens in the Security section.
- [x] Add the new variables to `.env.example`, `compose.yml` and the configuration table.
- [x] Confirm that CDN bot protection or firewall rules do not challenge the gateway's requests.
- [x] Cut a release of TakaWeb and deploy it.
- [ ] Release the TakaTime extension for Zed with the bridge. See [#8377](https://github.com/zed-industries/extensions/pull/8377).
- [x] End to end: create a token, configure an editor, edit a file and see it on the dashboard live.
- [x] Offline: cut the network, keep editing, restore it, and check that the queued entries arrive once and only once.

## Deployment checklist

Worth checking on any instance before using the bridge, since it makes TakaWeb reachable by editors and not only by a browser.

- [x] `TAKAWEB_URL` is the public `https://` address. Anything else leaves session cookies without `Secure` and turns off HSTS.
- [x] `TAKAWEB_TRUSTED_PROXIES` matches every proxy in front of TakaWeb, CDN included, and each of them is set up to trust the one before it. Otherwise every visitor shares the proxy's address, which breaks rate limits and the session list.
- [x] When a CDN sits in front, the origin only accepts connections from the CDN.
- [x] MongoDB stays bound to `127.0.0.1`.
- [x] TakaWeb's container only gets the read-only and writer credentials, never the root password.

## Later

- Bridge support in the TakaTime plugins for other editors, such as VS Code, JetBrains and Neovim, each with the gateway built in like Zed's.
- Scheduled backups of the TakaTime database.
- More import sources beyond WakaTime.
- Languages other than English.
