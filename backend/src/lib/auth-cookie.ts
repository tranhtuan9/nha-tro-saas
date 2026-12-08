import { CookieOptions, Request, Response } from 'express';

export const AUTH_COOKIE_NAME = 'nha_tro_token';

const DEFAULT_MAX_AGE = 60 * 60 * 1000;

function durationToMilliseconds(value: string): number | null {
  const match = /^(\d+)(ms|s|m|h|d)?$/.exec(value.trim());
  if (!match) return null;

  const amount = parseInt(match[1], 10);
  switch (match[2]) {
    case 'd':
      return amount * 24 * 60 * 60 * 1000;
    case 'h':
      return amount * 60 * 60 * 1000;
    case 'm':
      return amount * 60 * 1000;
    case 's':
      return amount * 1000;
    case 'ms':
      return amount;
    default:
      return amount * 1000;
  }
}

/** Thời hạn cookie khớp với thời hạn JWT (JWT_EXPIRES_IN trong .env). */
export function getAuthCookieMaxAge(): number {
  return durationToMilliseconds(process.env.JWT_EXPIRES_IN || '1h') ?? DEFAULT_MAX_AGE;
}

/** JWT nằm trong cookie httpOnly; frontend không đọc/ghi được giá trị này. */
export function setAuthCookie(res: Response, token: string, persistent = true): void {
  const options: CookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  };
  if (persistent) {
    options.maxAge = getAuthCookieMaxAge();
  }
  res.cookie(AUTH_COOKIE_NAME, token, options);
}

export function clearAuthCookie(res: Response): void {
  res.clearCookie(AUTH_COOKIE_NAME, { path: '/' });
}

/** Đọc cookie trực tiếp từ header, không cần cài cookie-parser. */
export function getTokenFromCookie(req: Request): string | null {
  const header = req.headers.cookie;
  if (!header) return null;

  for (const segment of header.split(';')) {
    const separator = segment.indexOf('=');
    if (separator === -1) continue;
    if (segment.slice(0, separator).trim() !== AUTH_COOKIE_NAME) continue;

    const raw = segment.slice(separator + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}
