export const finished = 'finished';
const marker = '__Host-signpuddle-window=';

export function active(channel) {
  return document.cookie.split('; ').includes(marker + channel.name);
}

export function mark(channel) {
  document.cookie = marker + channel.name + '; Max-Age=600; Secure; SameSite=Lax; Path=/';
  return active(channel);
}

export function unmark(channel) {
  if (active(channel)) document.cookie = marker + '; Max-Age=0; Secure; Path=/';
}
