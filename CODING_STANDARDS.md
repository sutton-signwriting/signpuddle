# Coding standards

- **Keep policy with its owner.** Routes parse input and render outcomes. Route and worker writes to existing Collections go through Collection Write Authorization. A visible button, a successful preview or a prior grant check never authorizes a later write.
- **Recheck access after waits.** Identify what can expire or change while waiting on a lock, Login or storage. Revalidate before disclosing private data, including on correction and retry pages.
- **Preserve the transaction.** Pass the caller’s database client through every helper that relies on its locks or participates in its change. Let the transaction owner commit or roll back. Defer mutations and withdrawal until the final session recheck succeeds.
- **Start with an ordinary form.** Preserve safe input, the chosen action and the plain FSW fallback through correction and retry without JavaScript. Enhance the same controls and server validation.
- **Preserve reading position.** Follow the selected hit and its originating results through layout and language changes, sign-in and both Back paths. Restore only what the current reader may see.
- **Prove the outcome.** Derive expected results from a worked example or contract. For denials, check the response body for disclosures and verify that protected state stayed unchanged.
- **Extract around a shared rule.** Centralize decisions that must stay consistent across callers. Keep similar steps separate when they have different reasons to change. Add extension points only when a real caller needs them.
