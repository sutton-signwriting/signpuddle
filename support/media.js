import { execFileSync } from 'node:child_process';

export function decodedWidth(image) {
  return image.evaluate(async img => {
    await img.decode();
    return img.naturalWidth;
  });
}

export function sample(format) {
  const args = format === 'mp4'
    ? ['-c:v', 'mpeg4', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4']
    : ['-c:v', format === 'jpg' ? 'mjpeg' : format, '-f', 'image2pipe'];
  return execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=16x16',
    '-frames:v', '1', '-threads', '1', ...args, '-']);
}

// An Entry may also have an account save form with its own CSRF token.
export function revisionForm(html) {
  const form = html.split('<form ').map(part => part.split('</form>')[0]).find(part => part.includes('name="revision"'));
  const value = field => new RegExp('name="' + field + '" value="([^"]*)"').exec(form)?.[1];
  const review = value('review');
  return { csrf: value('csrf'), revision: value('revision'), ...(review && { review }) };
}
