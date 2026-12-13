import { execFileSync } from 'node:child_process';

export function sample(format) {
  const args = format === 'mp4'
    ? ['-c:v', 'mpeg4', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4']
    : ['-c:v', format === 'jpg' ? 'mjpeg' : format, '-f', 'image2pipe'];
  return execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=16x16',
    '-frames:v', '1', '-threads', '1', ...args, '-']);
}
