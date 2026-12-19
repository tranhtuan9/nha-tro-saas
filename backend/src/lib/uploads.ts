import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { ApiError } from './ApiError';

export const UPLOADS_ROOT = path.resolve(process.cwd(), 'uploads');
const SUPPORT_UPLOADS_DIR = path.join(UPLOADS_ROOT, 'support');
const MAX_IMAGES = 3;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2MB / ảnh

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const DATA_URL_REGEX = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const EXISTING_UPLOAD_REGEX = /^\/uploads\/support\/[a-z]+-[0-9a-f-]+\.(?:jpg|png|webp)$/;

/**
 * Lưu tối đa 3 ảnh đính kèm cho phản ánh xuống đĩa (backend/uploads/support/)
 * và trả về đường dẫn tương đối (/uploads/support/<file>).
 */
export async function saveSupportImages(
  items: string[],
  prefix: 'renter' | 'landlord'
): Promise<string[]> {
  if (!items || items.length === 0) return [];
  if (items.length > MAX_IMAGES) {
    throw ApiError.badRequest('TOO_MANY_IMAGES', `Chỉ được đính kèm tối đa ${MAX_IMAGES} ảnh`);
  }

  await fs.mkdir(SUPPORT_UPLOADS_DIR, { recursive: true });
  const savedUrls: string[] = [];

  for (const raw of items) {
    const trimmed = raw.trim();
    if (EXISTING_UPLOAD_REGEX.test(trimmed)) {
      savedUrls.push(trimmed);
      continue;
    }

    const match = DATA_URL_REGEX.exec(trimmed);
    if (!match) {
      throw ApiError.badRequest(
        'INVALID_IMAGE',
        'Ảnh đính kèm phải có định dạng JPG, PNG hoặc WEBP'
      );
    }

    const [, mime, base64Data] = match;
    const ext = MIME_TO_EXT[mime];
    const buffer = Buffer.from(base64Data, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      throw ApiError.badRequest(
        'IMAGE_TOO_LARGE',
        'Mỗi ảnh đính kèm không được vượt quá 2MB'
      );
    }

    const filename = `${prefix}-${crypto.randomUUID()}.${ext}`;
    await fs.writeFile(path.join(SUPPORT_UPLOADS_DIR, filename), buffer);
    savedUrls.push(`/uploads/support/${filename}`);
  }

  return savedUrls;
}
