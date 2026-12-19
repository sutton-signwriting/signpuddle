const result = document.querySelector('.notation-result');
const output = result.querySelector('textarea');
const copy = result.querySelector('button');
const status = result.querySelector('[role=status]');

copy.hidden = false;
copy.onclick = async () => {
  if (copy.ariaDisabled === 'true') return;
  copy.ariaDisabled = 'true';
  status.textContent = '';
  try {
    await navigator.clipboard.writeText(output.value);
    status.textContent = status.dataset.copied;
  } catch {
    output.focus();
    output.select();
    status.textContent = status.dataset.fallback;
  } finally {
    copy.ariaDisabled = null;
  }
};
