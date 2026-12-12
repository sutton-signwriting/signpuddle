# SignPuddle (`signpuddle.org` + `test.signpuddle.org`)

Clean TypeScript/Node.js + PostgreSQL rewrite of legacy PHP SignPuddle 2.0 (`signbank.org/sp20`), backed by `login.signwriting.org` (OIDC) and Formal SignWriting libraries (`@sutton-signwriting/core`, `@sutton-signwriting/font-db`, `sgnw-components`, `signmaker`).

- Platform-wide decisions live in `~/Office/platform-plan` and are recorded locally in `docs/adr/`.
- Domain vocabulary lives in `GLOSSARY.md`.
- Public staging target: `test.signpuddle.org` (paired with `login-test.signwriting.org` on Nexus).

## Local development

Use an LTS release of Node.js (22, 24, or 26) and a local PostgreSQL instance.
Create a database and login role for SignPuddle, then provide that role's
connection URL in `DATABASE_URL`.

```sh
npm ci
npm run typecheck
npm run build
DATABASE_URL='postgresql://signpuddle:local-password@127.0.0.1:5432/signpuddle' PORT=3000 npm start
```

The service listens on `127.0.0.1`. `PORT` defaults to `3000`. Run
`curl -i http://127.0.0.1:3000/healthz` to check that the service can query
its configured database.

Run `npm test` with Docker available. The test builds the service and uses a
disposable PostgreSQL 17 container with synthetic credentials to check health
before, during, and after a database outage.
