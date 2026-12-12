import { createReadStream, existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

const ALLOWED = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

export function avatarRoot(): string {
  const configured = process.env.AVATAR_DIR?.trim();
  return resolve(configured && configured.length ? configured : join(process.cwd(), '.data', 'avatars'));
}

export function avatarContentType(key: string): string | null {
  const ext = key.split('.').pop()?.toLowerCase();
  for (const [type, suffix] of ALLOWED) {
    if (suffix === ext) return type;
  }
  return null;
}

export function resolveAvatarPath(key: string): string {
  const root = avatarRoot();
  const absolute = resolve(root, key);
  const normalizedRoot = normalize(root + sep);
  if (!absolute.startsWith(normalizedRoot) && absolute !== root) {
    throw new Error('Invalid avatar key');
  }
  return absolute;
}

export function saveAvatar(userId: string, buffer: Buffer, mime: string): string {
  const ext = ALLOWED.get(mime);
  if (!ext) throw new Error('Unsupported avatar type');
  if (buffer.length === 0 || buffer.length > AVATAR_MAX_BYTES) throw new Error('Invalid avatar size');
  const key = `${userId}/${randomUUID()}.${ext}`;
  const path = resolveAvatarPath(key);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buffer);
  return key;
}

export function removeAvatarFile(key: string | null | undefined): void {
  if (!key || key.startsWith('review:') || key.startsWith('oss:')) return;
  try {
    const path = resolveAvatarPath(key);
    if (existsSync(path)) unlinkSync(path);
  } catch {
    // Best-effort cleanup; missing/invalid files must not block account flows.
  }
}

export function openAvatarStream(key: string): { stream: Readable; contentType: string } | null {
  const contentType = avatarContentType(key);
  if (!contentType) return null;
  try {
    const path = resolveAvatarPath(key);
    if (!existsSync(path)) return null;
    return { stream: createReadStream(path), contentType };
  } catch {
    return null;
  }
}
