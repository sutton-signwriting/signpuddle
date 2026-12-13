// Process-local operational counts only. Keep URLs, identities, headers and
// error objects out of the journal, including during a prolonged outage.
export const failures = { grantChecks: 0, redirectMisses: 0, forbidden: 0, unavailable: 0 };

export function monitorFailures() {
  setInterval(() => {
    if (!Object.values(failures).some(Boolean)) return;
    console.log(JSON.stringify({ failures }));
    failures.grantChecks = failures.redirectMisses = failures.forbidden = failures.unavailable = 0;
  }, 60_000).unref();
}
