# Agents Guide

## Commands and tests

- Install with `pnpm install`; publish CI uses pnpm 9 and `pnpm install --frozen-lockfile`, so keep `pnpm-lock.yaml` in sync with dependency changes.
- `npm start` runs the server; `npm run dev` uses nodemon and watches YAML changes too. Use `node index.js --port 8080` to override the default port 3000.
- `npm run test:unit` is the CI check after dependency installation: the real YAML parser runs, external music requests are stubbed. CI uses Node 18, 20, 22, and 24.
- One file: `node --test test/match.test.js`. One test: `node --test --test-name-pattern="returns the first successful source" test/match.test.js` (runner options precede the file).
- `npm test` runs `test.js`, a live `unm` smoke check for song `557583842`, without assertions or `.env` loading.
- Unit tests stub dependencies via `Module._load`. Provider additions/renames may require updating `URL_HINTS` and source lists in `test/match.test.js`, plus the `byfuns` winner stub in `test/match-process-exit.test.js`.
- Preserve the test-only `loopKeepAlive` timer in `test/match.test.js`: production deadline timers are unref'd, and hanging-source tests otherwise get cancelled on Node 18/20/22.

## Runtime boundaries

- `index.js` is both package and CLI entrypoint: it exports the Express app plus `.matchID` and listens only when executed directly. `vercel.json` routes all requests to this exported app.
- The UI is plain `public/index.html`, served directly by Express. Static middleware resolves `public/` relative to the working directory; start the server from the repo root.
- Keep `dotenv.config()` before registry/custom provider imports in `index.js`. HTTP quality and timeouts are read per call; direct `src/match.js` consumers must load/set their own environment.
- API failures use the JSON body's `code` field (400/404/500); the Express handlers send them with `res.json()` and leave HTTP status at 200.

## Provider contracts

- `src/match.js` merges root `sources.yaml` with lazy `modules/*.js` once at require time; names sort into priority order and duplicates fail startup. Restart after config changes outside dev mode. `modules_archived/` is inactive.
- Add ordinary HTTP sources in `sources.yaml` (`name: URL`); `src/http-source.js` handles extraction, timeout, abort, optional body `result` path, quality and fallback. See README's source configuration examples.
- Custom JS sources export an async `(id, options = {})` returning a URL string or `null`, directly or as an object method named after the file. `unm` remains a custom SDK module.
- A specified `source` must be in the discovered module list before loading it; preserve this path-traversal guard.
- Default matching starts all providers concurrently, then selects the first success in source-name order. A slower higher-priority provider is awaited up to its deadline; lookup latency is approximately one timeout budget. Completion aborts outstanding requests.
- `UNBLOCK_MODULE_TIMEOUT_MS` defaults to 5000 ms, clamps positive values to 100–30000 ms, and falls back on invalid/nonpositive values. Use `getUnblockModuleTimeoutMs()` for runtime reads; the exported constant is only a require-time snapshot.
- Every outgoing axios request, including retries/fallbacks, must receive `timeout: getUnblockModuleTimeoutMs()` and `signal: options.signal`. Failures/timeouts yield `null`; suppress expected abort errors.
- YAML `fallback: true` retries once with redirects enabled only after request rejection; empty results and aborts must not retry. `/inner/modules` must use the same registry as matching.
- Keep core deadline timers unref'd and cleared after completion. `unm` uses `@unblockneteasemusic/server`, whose work cannot be cancelled; preserve its separate unref'd deadline and handling of late rejections.

## Release trigger

- On pushes to `main`, a changed `package.json` version with no existing `v<version>` tag triggers npm publishing and a GitHub release via `.github/workflows/publish.yml`. Treat version bumps as release actions.
