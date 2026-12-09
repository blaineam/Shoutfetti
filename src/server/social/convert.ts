// Instagram takes no GIFs, so a GIF is turned into a short MP4 first (with ffmpeg, when it is installed).
import { spawnSync } from 'node:child_process';
import { existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { probeVideo } from './probe.ts';

let found: boolean | undefined;
/** Whether ffmpeg can be run here. */
export const hasFfmpeg = (): boolean => (found ??= spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0);
/** For tests. */
export const forgetFfmpeg = () => { found = undefined; };

/** Instagram's Reels and carousel videos need at least 3 seconds. */
const MIN_SECONDS = 3;

/** Makes `gifPath` into `${gifPath}.mp4` once, looping it up to 3 seconds if it is shorter. Returns the new file. */
export function gifToMp4(gifPath: string): { path: string; size: number; width: number; height: number; duration: number } {
  const out = `${gifPath}.mp4`;
  if (!existsSync(out)) {
    const run = (loops: number) => {
      const part = `${out}.part.mp4`;
      rmSync(part, { force: true });
      const result = spawnSync('ffmpeg', ['-y', '-v', 'error', '-stream_loop', String(loops), '-i', gifPath, '-an', '-movflags', '+faststart', '-pix_fmt', 'yuv420p',
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-crf', '20', part], { timeout: 120_000 });
      if (result.status !== 0 || !existsSync(part)) throw new Error('The GIF could not be turned into a video.');
      return part;
    };
    let part = run(0);
    const first = probeVideo(part);
    if (first && first.duration > 0 && first.duration < MIN_SECONDS) part = run(Math.ceil(MIN_SECONDS / first.duration) - 1);
    renameSync(part, out);
  }
  const info = probeVideo(out);
  if (!info) throw new Error('The GIF could not be turned into a video.');
  return { path: out, size: statSync(out).size, width: info.width, height: info.height, duration: info.duration };
}
