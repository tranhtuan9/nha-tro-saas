"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { api, getApiErrorMessage, notifyApp } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Select, Textarea } from "@/components/ui/form";
import type { ApiEnvelope, ChatMessageItem, ChatThreadItem, Renter } from "@/lib/types";

export default function LandlordChatPage() {
  const { user } = useAuth();
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [closedManually, setClosedManually] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [opening, setOpening] = useState(false);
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

  const rentersSwr = useSWR<Renter[]>("/renters?pageSize=100", async (url: string) => {
    const res = await api.get<ApiEnvelope<Renter[]>>(url);
    return res.data.data;
  });

  const threads = useMemo(() => threadsSwr.data ?? [], [threadsSwr.data]);
  const activeThreadId = useMemo(() => {
    if (closedManually) return null;
    if (selectedThreadId && threads.some((t) => t.id === selectedThreadId)) {
      return selectedThreadId;
    }
    return threads[0]?.id ?? null;
  }, [selectedThreadId, closedManually, threads]);

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [threads, activeThreadId]
  );

  const filteredThreads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (t) =>
        t.peerName.toLowerCase().includes(q) ||
        (t.roomCode ?? "").toLowerCase().includes(q) ||
        (t.propertyName ?? "").toLowerCase().includes(q)
    );
  }, [threads, searchTerm]);

  const messagesSwr = useSWR<ChatMessageItem[]>(
    activeThreadId ? `/chat/threads/${activeThreadId}/messages` : null,
    async (url: string) => {
      const res = await api.get<ApiEnvelope<ChatMessageItem[]>>(url);
      return res.data.data;
    },
    { refreshInterval: 3000, revalidateOnFocus: true }
  );

  const messages = messagesSwr.data ?? [];

  useEffect(() => {
    if (!activeThreadId || !activeThread || activeThread.unreadCount === 0) return;
    void api.patch(`/chat/threads/${activeThreadId}/read`).then(() => {
      void threadsSwr.mutate();
    });
  }, [activeThreadId, activeThread, threadsSwr]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, activeThreadId]);

  const availableRenters = useMemo(() => {
    const existingIds = new Set(threads.map((t) => t.renterId));
    return (rentersSwr.data ?? []).filter((r) => !existingIds.has(r.id));
  }, [rentersSwr.data, threads]);

  async function handleStartThread(renterId: string) {
    if (!renterId) return;
    setOpening(true);
    setError(null);
    try {
      const res = await api.post<ApiEnvelope<ChatThreadItem>>("/chat/threads", {
        renterId,
      });
      await threadsSwr.mutate();
      setClosedManually(false);
      setSelectedThreadId(res.data.data.id);
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setOpening(false);
    }
  }

  async function handleSend() {
    if (!activeThreadId) return;
    const text = draft.trim();
    if (!text) return;
    setSending(true);
    setError(null);
    try {
      await api.post(`/chat/threads/${activeThreadId}/messages`, { content: text });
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
        breadcrumb="Chủ nhà trọ / Tin nhắn"
        title="Tin nhắn với người thuê"
        description="Trao đổi trực tiếp với từng người thuê phòng trong hệ thống."
      />

      {error && <Alert tone="error">{error}</Alert>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Cột trái: Danh sách cuộc trò chuyện */}
        <div className="flex h-[calc(100vh-230px)] min-h-[420px] max-h-[580px] flex-col rounded-xl border border-border bg-surface shadow-card lg:col-span-4">
          <div className="border-b border-border p-3 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">
              Cuộc trò chuyện ({threads.length})
            </p>
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Tìm tên người thuê hoặc phòng..."
              className="w-full rounded-lg border border-border bg-white px-3 py-1.5 text-xs text-ink placeholder:text-muted focus:border-primary focus:outline-none"
            />
            {availableRenters.length > 0 && (
              <Select
                value=""
                disabled={opening}
                onChange={(e) => void handleStartThread(e.target.value)}
                className="text-xs"
              >
                <option value="">
                  {opening ? "Đang mở cuộc trò chuyện..." : "+ Nhắn tin với người thuê mới..."}
                </option>
                {availableRenters.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.fullName}
                  </option>
                ))}
              </Select>
            )}
          </div>

          <div className="flex-1 divide-y divide-border overflow-y-auto">
            {threadsSwr.isLoading ? (
              <p className="p-4 text-sm text-muted">Đang tải...</p>
            ) : filteredThreads.length === 0 ? (
              <p className="p-4 text-sm text-muted">
                {threads.length === 0
                  ? "Chưa có cuộc trò chuyện nào. Chọn người thuê phía trên để bắt đầu nhắn tin."
                  : "Không tìm thấy cuộc trò chuyện phù hợp."}
              </p>
            ) : (
              filteredThreads.map((thread) => {
                const selected = thread.id === activeThreadId;
                return (
                  <button
                    key={thread.id}
                    type="button"
                    onClick={() => {
                      setClosedManually(false);
                      setSelectedThreadId(thread.id);
                    }}
                    className={`w-full px-4 py-3 text-left transition ${
                      selected ? "bg-primary/5" : "hover:bg-surface-muted/60"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate font-semibold text-ink">{thread.peerName}</p>
                      {thread.unreadCount > 0 && (
                        <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-white">
                          {thread.unreadCount}
                        </span>
                      )}
                    </div>
                    {thread.roomCode && (
                      <p className="text-xs text-muted">
                        Phòng {thread.roomCode}
                        {thread.propertyName ? ` · ${thread.propertyName}` : ""}
                      </p>
                    )}
                    {thread.lastMessage && (
                      <p className="mt-1 truncate text-xs text-muted">
                        {thread.lastMessage.senderId === user?.id ? "Bạn: " : ""}
                        {thread.lastMessage.content}
                      </p>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Cột phải: Khung chat */}
        <div className="flex h-[calc(100vh-230px)] min-h-[420px] max-h-[580px] flex-col rounded-xl border border-border bg-surface shadow-card lg:col-span-8">
          {!activeThread ? (
            <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted">
              Chọn một cuộc trò chuyện ở cột bên trái để xem và gửi tin nhắn.
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <div>
                  <p className="font-semibold text-ink">{activeThread.peerName}</p>
                  <p className="text-xs text-muted">
                    {activeThread.roomCode
                      ? `Phòng ${activeThread.roomCode}${activeThread.propertyName ? ` · ${activeThread.propertyName}` : ""}`
                      : "Người thuê trong nhà trọ"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setClosedManually(true);
                    setSelectedThreadId(null);
                  }}
                  className="rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-muted hover:bg-surface-muted hover:text-ink"
                >
                  Đóng
                </button>
              </div>

              <div className="flex-1 space-y-3 overflow-y-auto p-4">
                {messagesSwr.isLoading ? (
                  <p className="text-sm text-muted">Đang tải tin nhắn...</p>
                ) : messages.length === 0 ? (
                  <p className="text-sm text-muted">Chưa có tin nhắn nào. Hãy gửi lời chào đầu tiên!</p>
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
                    placeholder="Nhập tin nhắn gửi người thuê (Enter để gửi)..."
                  />
                  <Button
                    onClick={() => void handleSend()}
                    loading={sending}
                    disabled={!draft.trim()}
                  >
                    Gửi
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
