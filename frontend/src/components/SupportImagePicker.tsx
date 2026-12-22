"use client";

import { useState } from "react";
import { API_BASE_URL } from "@/lib/api";

const MAX_IMAGES = 3;
const ACCEPTED_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp"];

export function resolveAttachmentUrl(url: string): string {
  if (!url || url.startsWith("http") || url.startsWith("data:")) return url;
  const origin = API_BASE_URL.replace(/\/api\/?$/, "");
  return `${origin}${url}`;
}

async function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Không đọc được tệp ảnh"));
        return;
      }
      // Nếu ảnh <= 1.2MB thì dùng nguyên bản để giữ chất lượng.
      if (file.size <= 1.2 * 1024 * 1024) {
        resolve(reader.result);
        return;
      }
      const img = new Image();
      img.onload = () => {
        const maxSide = 1600;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(reader.result as string);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.onerror = () => resolve(reader.result as string);
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error("Không đọc được tệp ảnh"));
    reader.readAsDataURL(file);
  });
}

interface SupportImagePickerProps {
  images: string[];
  onChange: (next: string[]) => void;
  label?: string;
  maxImages?: number;
}

export function SupportImagePicker({
  images,
  onChange,
  label = "Ảnh đính kèm (tối đa 3 ảnh)",
  maxImages = MAX_IMAGES,
}: SupportImagePickerProps) {
  const [pickError, setPickError] = useState<string | null>(null);

  async function handleFiles(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;

    setPickError(null);
    const remaining = maxImages - images.length;
    if (remaining <= 0) {
      setPickError(`Chỉ được đính kèm tối đa ${maxImages} ảnh.`);
      return;
    }

    const picked = files.slice(0, remaining);
    const encoded: string[] = [];
    for (const file of picked) {
      if (!ACCEPTED_TYPES.includes(file.type)) {
        setPickError("Chỉ hỗ trợ ảnh JPG, PNG hoặc WEBP.");
        continue;
      }
      try {
        encoded.push(await fileToDataUrl(file));
      } catch {
        setPickError("Không đọc được một số ảnh đã chọn.");
      }
    }
    if (encoded.length > 0) {
      onChange([...images, ...encoded]);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="text-xs font-bold text-slate-700">{label}</label>
        {images.length < maxImages && (
          <label className="cursor-pointer rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
            + Chọn ảnh
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              className="hidden"
              onChange={(e) => void handleFiles(e)}
            />
          </label>
        )}
      </div>

      {pickError && <p className="text-xs text-red-600">{pickError}</p>}

      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((src, idx) => (
            <div key={`${src.slice(0, 32)}-${idx}`} className="relative h-20 w-20 overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
              <img
                src={resolveAttachmentUrl(src)}
                alt={`Ảnh đính kèm ${idx + 1}`}
                className="h-full w-full object-cover"
              />
              <button
                type="button"
                onClick={() => onChange(images.filter((_, i) => i !== idx))}
                aria-label="Xóa ảnh"
                className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/70 text-[11px] font-bold text-white hover:bg-black"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SupportImageGallery({ urls }: { urls?: string[] }) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  if (!urls || urls.length === 0) return null;

  return (
    <>
      <div className="mt-2 flex flex-wrap gap-2">
        {urls.map((url, idx) => {
          const fullUrl = resolveAttachmentUrl(url);
          return (
            <button
              key={`${url}-${idx}`}
              type="button"
              onClick={() => setPreviewUrl(fullUrl)}
              className="h-20 w-20 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 transition hover:opacity-90"
            >
              <img
                src={fullUrl}
                alt={`Ảnh ${idx + 1}`}
                className="h-full w-full object-cover"
              />
            </button>
          );
        })}
      </div>

      {previewUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setPreviewUrl(null)}
        >
          <div className="relative max-h-[90vh] max-w-4xl" onClick={(e) => e.stopPropagation()}>
            <img
              src={previewUrl}
              alt="Xem ảnh phóng to"
              className="max-h-[85vh] max-w-full rounded-lg object-contain"
            />
            <button
              type="button"
              onClick={() => setPreviewUrl(null)}
              className="absolute -right-3 -top-3 flex h-8 w-8 items-center justify-center rounded-full bg-white text-sm font-bold text-slate-900 shadow"
            >
              ×
            </button>
          </div>
        </div>
      )}
    </>
  );
}
