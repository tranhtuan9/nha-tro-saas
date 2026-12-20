"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { api, getApiErrorMessage, notifyApp } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Textarea } from "@/components/ui/form";
import { ChatMessageBubble, useChatStream } from "@/components/ChatHelpers";
import { SupportImagePicker } from "@/components/SupportImagePicker";
import type { ApiEnvelope, ChatMessageItem, ChatThreadItem } from "@/lib/types";

export default function RenterChatPage() {
  const { user } = useAuth();
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [showImagePicker, setShowImagePicker] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const threadsSwr = useSWR<ChatThreadItem[]>(
    "/chat/threads",
    async (url: string) => {
      const res = await api.get<ApiEnvelope<ChatThreadItem[]>>(url);
      return res.data.data;
    },
    { revalidateOnFocus: true }
  );

  const thread = threadsSwr.data?.[0] ?? null;

  const messagesSwr = useSWR<ChatMessageItem[]>(
    thread ? `/chat/threads/${thread.id}/messages` : null,
    async (url: string) => {
      const res = await api.get<ApiEnvelope<ChatMessageItem[]>>(url);
      return res.data.data;
    },
    { revalidateOnFocus: true }
  );

  const messages = messagesSwr.data ?? [];

  const handleStreamEvent = useCallback(
    (event: { type: string; threadId?: string }) => {
      if (event.type === "new_message" || event.type === "thread_read") {
        void threadsSwr.mutate();
        if (!event.threadId || event.threadId === thread?.id) {
          void messagesSwr.mutate();
        }
      }
    },
    [messagesSwr, thread?.id, threadsSwr]
  );

  useChatStream(true, handleStreamEvent);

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
    if (!text && attachments.length === 0) return;
    setSending(true);
    setError(null);
    try {
      await api.post(`/chat/threads/${thread.id}/messages`, {
        content: text,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      setDraft("");
      setAttachments([]);
      setShowImagePicker(false);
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
        description="Trao đổi trực tiếp tức thì (SSE) và gửi ảnh chụp sự cố, đồng hồ cho chủ nhà trọ."
      />

      {error && <Alert tone="error">{error}</Alert>}

      <div className="flex h-[calc(100vh-230px)] min-h-[420px] max-h-[600px] flex-col rounded-xl border border-border bg-surface shadow-card">
        <div className="border-b border-border px-4 py-3">
          <p className="font-semibold text-ink">
            {thread ? `Chủ trọ: ${thread.peerName}` : "Chủ nhà trọ"}
          </p>
          <p className="text-xs text-muted">Kết nối trực tiếp theo thời gian thực</p>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {threadsSwr.isLoading || messagesSwr.isLoading ? (
            <p className="text-sm text-muted">Đang tải cuộc trò chuyện...</p>
          ) : messages.length === 0 ? (
            <p className="text-sm text-muted">
              Chưa có tin nhắn nào. Bạn có thể gửi câu hỏi hoặc ảnh trực tiếp cho chủ nhà trọ tại đây.
            </p>
          ) : (
            messages.map((msg) => (
              <ChatMessageBubble
                key={msg.id}
                msg={msg}
                isMine={msg.senderId === user?.id}
                viewerRole="RENTER"
              />
            ))
          )}
          <div ref={bottomRef} />
        </div>

        {showImagePicker && (
          <div className="border-t border-border bg-surface-muted/40 px-4 py-2">
            <SupportImagePicker
              images={attachments}
              onChange={setAttachments}
              label="Đính kèm ảnh (tối đa 3 ảnh)"
            />
          </div>
        )}

        <div className="border-t border-border p-3 space-y-2">
          <div>
            <button
              type="button"
              onClick={() => setShowImagePicker((v) => !v)}
              className="rounded-md border border-border bg-white px-2.5 py-1 text-xs font-medium text-ink hover:bg-surface-muted"
            >
              + Gửi ảnh {attachments.length > 0 ? `(${attachments.length})` : ""}
            </button>
          </div>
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
              disabled={!thread || (!draft.trim() && attachments.length === 0)}
            >
              Gửi
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
