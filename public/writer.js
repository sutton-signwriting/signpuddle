const editor = document.getElementById('editor');
const statusLine = editor.querySelector('[role=status]');
const labels = statusLine.dataset;
let timer;
let saving;
let failed = false;
let changes = 0;
let submitting = false;

async function save(version) {
  statusLine.textContent = labels.saving;
  try {
    const data = new URLSearchParams(new FormData(editor));
    data.set('action', 'autosave');
    const response = await fetch(editor.getAttribute('action'), { method: 'POST', body: data, redirect: 'error' });
    if (!response.ok) throw Error();
    const { binding, draft, revision } = await response.json();
    editor.elements.binding.value = binding;
    const discard = document.querySelector('#discard form');
    discard.elements.draft.value = draft;
    discard.elements.revision.value = revision;
    discard.elements.confirm.checked = false;
    discard.parentElement.hidden = false;
    statusLine.textContent = changes === version ? labels.saved : labels.unsaved;
  } catch {
    failed = true;
    statusLine.textContent = labels.failed;
    document.getElementById('resume').hidden = false;
  } finally {
    saving = undefined;
    if (!failed && !submitting && changes !== version) schedule();
  }
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => { saving = save(changes); }, 900);
}

editor.addEventListener('input', () => {
  if (failed || submitting) return;
  changes++;
  statusLine.textContent = labels.unsaved;
  if (!saving) schedule();
});

// Every write rotates the form binding. Wait for the in-flight response
// before sending the latest fields with the writer's chosen button.
editor.addEventListener('submit', async event => {
  clearTimeout(timer);
  if (failed || submitting) return event.preventDefault();
  if (!saving) return;
  event.preventDefault();
  submitting = true;
  await saving;
  submitting = false;
  if (!failed) editor.requestSubmit(event.submitter);
});
