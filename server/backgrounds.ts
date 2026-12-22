import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_BACKGROUNDS = 30;
export const MAX_BACKGROUND_BYTES = 3 * 1024 * 1024;
export const BACKGROUND_NAME_MAX = 40;
/** The only file names ever served from /media/backgrounds: 32 random hex digits and a known extension. */
export const BACKGROUND_FILE_RE = /^[0-9a-f]{32}\.(png|jpg|webp)$/;

export type ImageExt = 'png' | 'jpg' | 'webp';

export const IMAGE_MIME: Record<ImageExt, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

export interface BackgroundRecord {
  id: string;
  name: string;
  file: string;
  createdAt: number;
}

/** Detects the image type from the first bytes; the Content-Type header and the file name are never trusted. */
export function sniffImage(buf: Buffer): ImageExt | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** Display name: control characters dropped, whitespace collapsed, at most 40 characters. */
export function cleanName(raw: unknown): string {
  // eslint-disable-next-line no-control-regex
  const t = (typeof raw === 'string' ? raw : '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(t).slice(0, BACKGROUND_NAME_MAX).join('') || 'Фон';
}

export type AddResult = { ok: true; record: BackgroundRecord } | { ok: false; error: 'bad_image' | 'too_large' | 'too_many' };

/** Uploaded background images: files in `<dataDir>/backgrounds` plus an `index.json` list. */
export class BackgroundStore {
  readonly dir: string;
  private list: BackgroundRecord[] = [];

  /** Identifies the version of index.json that `list` was read from. */
  private stamp = '';

  constructor(
    dataDir: string,
    private readonly warn: (m: string) => void = (m) => console.warn(m),
  ) {
    this.dir = path.join(dataDir, 'backgrounds');
    fs.mkdirSync(this.dir, { recursive: true });
    this.refresh();
  }

  /** Re-reads index.json when another process (or anything else) has written it since. */
  private refresh(): void {
    const index = path.join(this.dir, 'index.json');
    let stamp = 'missing';
    try {
      const st = fs.statSync(index);
      stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return; // keep what we have
    }
    if (stamp === this.stamp) return;
    this.stamp = stamp;
    if (stamp === 'missing') {
      this.list = [];
      return;
    }
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(index, 'utf8'));
      if (Array.isArray(raw)) {
        this.list = raw.filter(
          (r): r is BackgroundRecord =>
            typeof r === 'object' &&
            r !== null &&
            typeof r.id === 'string' &&
            /^[0-9a-f]{12}$/.test(r.id) &&
            typeof r.name === 'string' &&
            typeof r.file === 'string' &&
            BACKGROUND_FILE_RE.test(r.file) &&
            typeof r.createdAt === 'number' &&
            fs.existsSync(path.join(this.dir, r.file)),
        );
      }
    } catch {
      this.warn('backgrounds: index.json is unreadable, keeping the previous list');
    }
  }

  all(): BackgroundRecord[] {
    this.refresh();
    return [...this.list];
  }

  find(id: string): BackgroundRecord | undefined {
    this.refresh();
    return this.list.find((b) => b.id === id);
  }

  add(name: string, data: Buffer): AddResult {
    if (data.length > MAX_BACKGROUND_BYTES) return { ok: false, error: 'too_large' };
    const ext = sniffImage(data);
    if (!ext) return { ok: false, error: 'bad_image' };
    this.refresh(); // never write back a stale list
    if (this.list.length >= MAX_BACKGROUNDS) return { ok: false, error: 'too_many' };
    const file = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
    const record: BackgroundRecord = { id: crypto.randomBytes(6).toString('hex'), name: cleanName(name), file, createdAt: Date.now() };
    fs.writeFileSync(path.join(this.dir, file), data, { flag: 'wx' });
    this.list.push(record);
    this.save();
    return { ok: true, record };
  }

  remove(id: string): boolean {
    const record = this.find(id);
    if (!record) return false;
    this.list = this.list.filter((b) => b.id !== id);
    this.save();
    fs.rmSync(path.join(this.dir, record.file), { force: true });
    return true;
  }

  private save(): void {
    const target = path.join(this.dir, 'index.json');
    const tmp = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.list, null, 1), 'utf8');
    fs.renameSync(tmp, target);
  }
}
