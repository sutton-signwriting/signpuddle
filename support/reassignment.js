import assert from 'node:assert/strict';

export function assignmentConfirmation(html, expectedAccount) {
  const value = key => new RegExp('name="' + key + '" value="([^"]+)"').exec(html)?.[1];
  const account = value('account');
  const csrf = value('csrf');
  const review = value('review');
  assert.equal(account, expectedAccount);
  assert.ok(csrf && review);
  return { csrf, account, review, action: 'reassign' };
}
