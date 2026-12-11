import { execFile } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

// Le démultiplexeur est imposé selon le type annoncé : ffmpeg ne devine pas le format.
const DEMUX: Record<string, string> = {
  "video/mp4": "mov,mp4,m4a,3gp,3g2,mj2",
  "video/quicktime": "mov,mp4,m4a,3gp,3g2,mj2",
  "video/webm": "matroska,webm",
};
export const videoTypes = Object.keys(DEMUX);

/** Extrait la piste son d'une vidéo (5 minutes max, mono, 16 kHz). Demande ffmpeg (FFMPEG_PATH). */
export async function extractAudio(video: Buffer, mime: string, ffmpeg: string): Promise<Buffer> {
  const demux = DEMUX[mime];
  if (!demux) throw new Error("Type de vidéo non accepté.");
  const dir = await mkdtemp(join(tmpdir(), "mcpsn-"));
  const input = join(dir, "in-" + randomBytes(4).toString("hex"));
  const output = join(dir, "out.wav");
  try {
    await writeFile(input, video);
    await new Promise<void>((resolve, reject) => {
      execFile(ffmpeg, [
        "-nostdin", "-hide_banner", "-loglevel", "error",
        "-protocol_whitelist", "file",          // jamais d'appel réseau demandé par le fichier
        "-f", demux, "-i", input,
        "-vn", "-t", "300", "-ac", "1", "-ar", "16000", "-f", "wav", output,
      ], { timeout: 60_000, maxBuffer: 1024 * 1024 }, (err) =>
        err ? reject(new Error("Impossible de lire cette vidéo.")) : resolve());
    });
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
