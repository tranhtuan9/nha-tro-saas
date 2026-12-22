import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { ApiError } from './ApiError';

export const UPLOADS_ROOT = path.resolve(process.cwd(), 'uploads');
const MAX_IMAGES = 3;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2MB / ảnh

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const DATA_URL_REGEX = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/;

async function uploadToCloudinary(
  dataUrl: string,
  folder: string
): Promise<string | null> {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();

  if (!cloudName || !apiKey || !apiSecret) {
    return null;
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const fullFolder = `nha-tro-saas/${folder}`;
  const signaturePayload = `folder=${fullFolder}&timestamp=${timestamp}${apiSecret}`;
  const signature = crypto.createHash('sha1').update(signaturePayload).digest('hex');

  const form = new FormData();
  form.append('file', dataUrl);
  form.append('api_key', apiKey);
  form.append('timestamp', String(timestamp));
  form.append('folder', fullFolder);
  form.append('signature', signature);

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`,
    { method: 'POST', body: form }
  );

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw ApiError.badRequest(
      'UPLOAD_FAILED',
      `Không thể tải ảnh lên Cloudinary${errText ? `: ${errText.slice(0, 120)}` : ''}`
    );
  }

  const result = (await response.json()) as { secure_url?: string };
  if (!result.secure_url) {
    throw ApiError.badRequest('UPLOAD_FAILED', 'Cloudinary không trả về đường dẫn ảnh');
  }
  return result.secure_url;
}

async function saveImagesToFolder(
  folder: 'support' | 'chat' | 'properties' | 'rooms' | 'handover',
  items: string[],
  prefix: 'renter' | 'landlord',
  maxImages: number = MAX_IMAGES
): Promise<string[]> {
  if (!items || items.length === 0) return [];
  if (items.length > maxImages) {
    throw ApiError.badRequest('TOO_MANY_IMAGES', `Chỉ được đính kèm tối đa ${maxImages} ảnh`);
  }

  const targetDir = path.join(UPLOADS_ROOT, folder);
  const existingRegex = new RegExp(`^\\/uploads\\/${folder}\\/[a-z]+-[0-9a-f-]+\\.(?:jpg|png|webp)$`);
  const cloudinaryRegex = /^https:\/\/res\.cloudinary\.com\/.+$/;
  const savedUrls: string[] = [];

  for (const raw of items) {
    const trimmed = raw.trim();
    if (existingRegex.test(trimmed) || cloudinaryRegex.test(trimmed)) {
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

    const cloudUrl = await uploadToCloudinary(trimmed, folder);
    if (cloudUrl) {
      savedUrls.push(cloudUrl);
      continue;
    }

    await fs.mkdir(targetDir, { recursive: true });
    const filename = `${prefix}-${crypto.randomUUID()}.${ext}`;
    await fs.writeFile(path.join(targetDir, filename), buffer);
    savedUrls.push(`/uploads/${folder}/${filename}`);
  }

  return savedUrls;
}

/**
 * Lưu tối đa 3 ảnh đính kèm cho phản ánh xuống đĩa (backend/uploads/support/)
 * và trả về đường dẫn tương đối (/uploads/support/<file>).
 */
export async function saveSupportImages(
  items: string[],
  prefix: 'renter' | 'landlord'
): Promise<string[]> {
  return saveImagesToFolder('support', items, prefix);
}

/**
 * Lưu tối đa 3 ảnh đính kèm cho tin nhắn chat xuống đĩa (backend/uploads/chat/)
 * và trả về đường dẫn tương đối (/uploads/chat/<file>).
 */
export async function saveChatImages(
  items: string[],
  prefix: 'renter' | 'landlord'
): Promise<string[]> {
  return saveImagesToFolder('chat', items, prefix);
}

export async function savePropertyImages(items: string[]): Promise<string[]> {
  return saveImagesToFolder('properties', items, 'landlord', 5);
}

export async function saveRoomImages(items: string[]): Promise<string[]> {
  return saveImagesToFolder('rooms', items, 'landlord', 5);
}

export async function saveHandoverImages(items: string[]): Promise<string[]> {
  return saveImagesToFolder('handover', items, 'landlord', 5);
}
