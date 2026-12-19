const editor = document.getElementById('editor');
const fields = editor.querySelectorAll('textarea, input[type=text]');
const versionForms = document.querySelectorAll('form[data-version]');
const statusLine = editor.querySelector('[role=status]');
const labels = statusLine.dataset;
let timer;
let saving;
let failed = false;
let changes = 0;
let submitting = false;

function versionActions(enabled) {
  for (const form of versionForms) {
    form.querySelector('button').disabled = !enabled;
    if (form.elements.confirm) form.elements.confirm.disabled = !enabled;
  }
}

async function save(version) {
  versionActions(false);
  statusLine.textContent = labels.saving;
  try {
    const data = new URLSearchParams(new FormData(editor));
    data.set('action', 'autosave');
    const response = await fetch(editor.getAttribute('action'), { method: 'POST', body: data, redirect: 'error' });
    if (response.status === 422 && (await response.json()).invalid === 'topic') {
      if (version === changes) {
        editor.elements.topic.setAttribute('aria-invalid', 'true');
        statusLine.textContent = labels.invalidTopic;
      }
      return;
    }
    if (!response.ok) throw Error();
    const { binding, draft, revision } = await response.json();
    editor.elements.binding.value = binding;
    for (const form of versionForms) {
      form.elements.draft.value = draft;
      form.elements.revision.value = revision;
      if (form.elements.confirm) form.elements.confirm.checked = false;
    }
    // Compare against the snapshot sent, even if the writer has typed ahead.
    for (const label of document.querySelectorAll('[data-revision]')) label.textContent = revision;
    const saved = document.getElementById('saved-copy');
    if (saved) {
      for (const cell of saved.querySelectorAll('[data-field]')) {
        const field = cell.dataset.field;
        const value = data.get(field);
        cell.textContent = field === 'topic' ? value.trim() : value;
      }
      saved.hidden = false;
    }
    document.getElementById('discard').hidden = false;
    statusLine.textContent = changes === version ? labels.saved : labels.unsaved;
  } catch {
    failed = true;
    statusLine.textContent = labels.failed;
    // The server might have consumed the binding even when the response was lost.
    for (const control of editor.elements) {
      if (control.type === 'submit') control.disabled = true;
    }
    const resume = document.getElementById('resume');
    resume.hidden = false;
    if (submitting) resume.focus();
  } finally {
    saving = undefined;
    if (!failed && !submitting) versionActions(true);
    if (!failed && !submitting && changes !== version) schedule();
  }
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => { saving = save(changes); }, 900);
}

editor.addEventListener('input', event => {
  if (event.target === editor.elements.topic) editor.elements.topic.removeAttribute('aria-invalid');
  if (failed || submitting) return;
  changes++;
  statusLine.textContent = labels.unsaved;
  if (!saving && !editor.hasAttribute('data-stale')) schedule();
});

for (const form of versionForms) {
  form.addEventListener('submit', event => {
    if (saving || submitting || failed) return event.preventDefault();
    clearTimeout(timer);
  });
}

// Every write rotates the form binding. Wait for the in-flight response
// before sending the latest fields with the writer's chosen button.
editor.addEventListener('submit', async event => {
  clearTimeout(timer);
  if (failed || submitting) return event.preventDefault();
  if (!saving) return;
  event.preventDefault();
  submitting = true;
  for (const field of fields) field.readOnly = true;
  await saving;
  submitting = false;
  if (failed) {
    for (const field of fields) field.readOnly = false;
  } else editor.requestSubmit(event.submitter);
});
