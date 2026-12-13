# Ticket tests

Before editing, save the starting commit with `base=$(git rev-parse HEAD)`. Keep the hash through review.

## Pre-agreed TDD seams

For unattended ticket work, name the applicable seams and proceed without another confirmation.

- Exercise HTTP routes and ordinary forms for status, permissions and persisted state. Follow `test/admin.test.js` and `test/writer.test.js`.
- Use Playwright Chromium with JavaScript off and on for progressive workflows. Follow `test/translate.test.js` for choices, draft handoff and revoked access.
- Exercise CLI commands and worker entry points against disposable PostgreSQL and synthetic services for imports, publication and delivery. See `test/web-import.test.js` and `test/activity.test.js`.

Start with a failing assertion for the requested behavior. Run `npm run build && node --test --test-concurrency=1 test/translate.test.js` with the relevant file, then implement and rerun. If a new boundary needs a decision, record the gap and leave the ticket open.

## Completion and review

Stage all ticket changes and run `npm run check:ticket -- "$base"`. It checks the entire ticket through the staged changes for an added or updated test file, then runs typechecking and the full suite.

Map each changed behavior to an automated assertion in the verification evidence. Review the assertions themselves. A fixture change, manual browser check or green baseline alone leaves the behavior unverified.

Use `npm test` for full runs. It serializes files because Docker container startup and teardown in other files can coincide with Chromium `ERR_NETWORK_CHANGED` on loopback. Avoid overlapping separate suite runs on the same host.
