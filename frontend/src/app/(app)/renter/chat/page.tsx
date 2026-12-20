"use client";

import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { api, getApiErrorMessage, notifyApp } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Textarea } from "@/components/ui/form";
import type { ApiEnvelope, ChatMessageItem, ChatThreadItem } from "@/lib/types";

export default function RenterChatPage() {
  const { user } = useAuth();
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const threadsSwr = useSWR<ChatThreadItem[]>(
    "/chat/threads",
    async (url: string) => {
      const res = await api.get<ApiEnvelope<ChatThreadItem[]>>(url);
      return res.data.data;
    },
    { refreshInterval: 3000, revalidateOnFocus: true }
  );

  const thread = threadsSwr.data?.[0] ?? null;

  const messagesSwr = useSWR<ChatMessageItem[]>(
    thread ? `/chat/threads/${thread.id}/messages` : null,
    async (url: string) => {
      const res = await api.get<ApiEnvelope<ChatMessageItem[]>>(url);
      return res.data.data;
    },
    { refreshInterval: 3000, revalidateOnFocus: true }
  );

  const messages = messagesSwr.data ?? [];

  useEffect(() => {
    if (!thread || thread.unreadCount === 0) return;
    void api.patch(`/chat/threads/${thread.id}/read`).then(() => {
      void threadsSwr.mutate();
    });
  }, [thread, threadsSwr]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  async function handleSend() {
    if (!thread) return;
    const text = draft.trim();
    if (!text) return;
    setSending(true);
    setError(null);
    try {
      await api.post(`/chat/threads/${thread.id}/messages`, { content: text });
      setDraft("");
      await Promise.all([messagesSwr.mutate(), threadsSwr.mutate()]);
    } catch (err) {
      const msg = getApiErrorMessage(err);
      setError(msg);
      notifyApp({ tone: "error", message: msg });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumb="Người thuê phòng / Nhắn tin chủ trọ"
        title="Nhắn tin với chủ trọ"
        description="Trao đổi trực tiếp với chủ nhà trọ về hợp đồng, phòng ở hoặc sự cố."
      />

      {error && <Alert tone="error">{error}</Alert>}

      <div className="flex h-[calc(100vh-230px)] min-h-[420px] max-h-[580px] flex-col rounded-xl border border-border bg-surface shadow-card">
        <div className="border-b border-border px-4 py-3">
          <p className="font-semibold text-ink">
            {thread ? `Chủ trọ: ${thread.peerName}` : "Chủ nhà trọ"}
          </p>
          <p className="text-xs text-muted">Tin nhắn được cập nhật tự động</p>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {threadsSwr.isLoading || messagesSwr.isLoading ? (
            <p className="text-sm text-muted">Đang tải cuộc trò chuyện...</p>
          ) : messages.length === 0 ? (
            <p className="text-sm text-muted">
              Chưa có tin nhắn nào. Bạn có thể gửi câu hỏi trực tiếp cho chủ nhà trọ tại đây.
            </p>
          ) : (
            messages.map((msg) => {
              const isMine = msg.senderId === user?.id;
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}
                >
                  <div
                    className={`max-w-[78%] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap ${
                      isMine
                        ? "bg-primary text-white"
                        : "border border-border bg-surface-muted text-ink"
                    }`}
                  >
                    {msg.content}
                  </div>
                  <span className="mt-1 text-[11px] text-muted">
                    {formatDateTime(msg.createdAt)}
                  </span>
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>

        <div className="border-t border-border p-3">
          <div className="flex items-end gap-2">
            <Textarea
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="Nhập tin nhắn gửi chủ trọ (Enter để gửi)..."
            />
            <Button
              onClick={() => void handleSend()}
              loading={sending}
              disabled={!thread || !draft.trim()}
            >
              Gửi
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
