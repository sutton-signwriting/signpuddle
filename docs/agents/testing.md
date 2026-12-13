# Ticket tests

Before editing, save the starting commit with `base=$(git rev-parse HEAD)`. Keep the hash through review.

## Pre-agreed TDD seams

For unattended tickets, name the applicable seams and proceed. Use disposable PostgreSQL and synthetic services and data.

- Exercise HTTP routes and ordinary form submissions for status, permissions and persisted state. See the request tests in `test/admin.test.js` and `test/writer.test.js`.
- Exercise CLI commands and worker entry points for imports, publication and delivery. See `test/web-import.test.js` and `test/activity.test.js`.

Start with one failing assertion. For a fast red-green loop, substitute the relevant file in this command, implement the behavior and rerun it.

```sh
npm run build && node --test --test-concurrency=1 test/activity.test.js
```

If a new boundary needs a decision, record the gap and leave the ticket open.

## Browser checks

Once the behavior works through the fast seams, run slower Playwright Chromium checks for progressive workflows with JavaScript off and on. Follow `test/translate.test.js` for choices, draft handoff and revoked access.

## Completion and review

Stage all ticket changes and run `npm run check:ticket -- "$base"`. It checks the entire ticket through the staged changes for an added or updated test file when implementation changes, then runs lint, typechecking and the full suite.

`tsc --noEmit` covers `src/**/*.ts`. The JavaScript tests in `test/*.test.js` sit outside `tsconfig.json`. Both `npm run lint` and `node --test` cover them.

Map each changed behavior to an automated assertion in the verification evidence. Review the assertions themselves. A fixture change, manual browser check or green baseline alone leaves the behavior unverified.

Use `npm test` for full runs. It serializes files because Docker container startup and teardown in other files can coincide with Chromium `ERR_NETWORK_CHANGED` on loopback. Avoid overlapping separate suite runs on the same host.
