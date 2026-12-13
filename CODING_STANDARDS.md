# Coding standards

- **Keep policy with its owner.** Routes parse input and render outcomes. Route and worker writes to existing Collections go through Collection Write Authorization. A visible button, a successful preview or a prior grant check never authorizes a later write.
- **Preserve the transaction.** Pass the caller’s database client through every helper that relies on its locks or participates in its change. Let the transaction owner commit or roll back. Defer mutations and withdrawal until the final session recheck succeeds.
- **Start with an ordinary form.** A user must be able to submit, correct errors and recover entered values without JavaScript. Enhance the same controls and server validation. Preserve the chosen submit action and the plain FSW fallback.
- **Prove the outcome.** Choose the fastest public seam that exposes the behavior. Derive expected results from a worked example or contract. For denied writes, assert both the response and the absence of unintended changes or disclosures.
- **Extract around a shared rule.** Centralize decisions that must stay consistent across callers. Keep similar steps separate when they have different reasons to change. Add extension points only when a real caller needs them.
