# Ticket tests

Before editing, save the starting commit with `base=$(git rev-parse HEAD)`. Keep the hash through review.

## Pre-agreed TDD seams

Name the applicable seams and proceed, including on unattended runs. Use disposable PostgreSQL and synthetic services and data.

- Exercise HTTP routes and ordinary form submissions for status, permissions and persisted state. See the request tests in `test/admin.test.js` and `test/writer.test.js`.
- Exercise CLI commands and worker entry points for imports, publication and delivery. See `test/web-import.test.js` and `test/activity.test.js`.
- Exercise proxy behavior through the rendered staging and production configurations in `test/nexus-nginx.test.js`.

Start with one failing assertion. For a fast red-green loop, substitute the relevant file in this command, implement the behavior and rerun it.

```sh
npm run build && node --test --test-concurrency=1 test/activity.test.js
```

If a behavior needs a new test boundary, record the decision needed and pause that behavior before implementation. Continue testing the agreed paths and leave the ticket open.

## Browser checks

Once the behavior works through the fast seams, run slower Playwright Chromium checks for progressive workflows with JavaScript off and on. Follow `test/translate.test.js` for choices, draft handoff and revoked access.

Give independent scenarios their own sessions and rate-limited client identities. Wait for the destination, focus or decoded images that the assertion depends on. For races, hold the relevant lock or response and change access before releasing it.

## Completion and review

Use focused tests during review. After review fixes, stage all ticket changes and run `npm run check:ticket -- "$base"` against the original base. Keep the code, templates and tests unchanged during the run. The check looks for an added or updated test file across the whole implementation diff, then runs lint, typechecking and the full suite.

`tsc --noEmit` covers `src/**/*.ts`. The JavaScript tests in `test/*.test.js` sit outside `tsconfig.json`. Both `npm run lint` and `node --test` cover them.

Record the first failing assertion and map each changed behavior to a passing automated assertion in the ticket. Review the assertions themselves. A fixture change, manual browser check or green baseline alone leaves the behavior unverified.

Use `npm test` for full runs. It serializes files because Docker container startup and teardown in other files can coincide with Chromium `ERR_NETWORK_CHANGED` on loopback. Avoid overlapping separate suite runs on the same host.

For an intermittent failure, capture the first error, rerun the affected file in isolation and repeat the full ticket check. Record both outcomes. Keep retries out of application requests and test bodies.
