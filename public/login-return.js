const back = document.querySelector('a[data-channel]');
history.replaceState(null, '', back.href);
const completion = new BroadcastChannel(back.dataset.channel);
completion.postMessage('finished');
completion.close();

// Login isolates its browsing context group. Only this window can close
// itself. Leave the link available if the reader never clears its marker.
setTimeout(() => {
  if (!document.cookie.split('; ').includes('__Host-signpuddle-window=' + completion.name)) window.close();
}, 300);
