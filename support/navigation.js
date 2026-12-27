// A click can finish at commit. Finish the current document first so its load
// cannot satisfy the wait, even when a form redirects back to the same URL.
// Fragment links and history.replaceState() do not load a new document.
export async function navigate(page, action) {
  await page.waitForLoadState();
  await Promise.all([page.waitForEvent('load'), action()]);
}

export function clickAndNavigate(locator) {
  return navigate(locator.page(), () => locator.click());
}

export function tapAndNavigate(locator) {
  return navigate(locator.page(), () => locator.tap());
}

export function enterAndNavigate(locator) {
  return navigate(locator.page(), () => locator.press('Enter'));
}
