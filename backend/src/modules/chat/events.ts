import { EventEmitter } from 'events';

export type ChatStreamEvent =
  | { type: 'new_message'; threadId: string; senderId: string }
  | { type: 'thread_read'; threadId: string };

const emitter = new EventEmitter();
emitter.setMaxListeners(0);

function channelKey(tenantId: string, userId: string): string {
  return `${tenantId}:${userId}`;
}

export function emitChatEvent(
  tenantId: string,
  userIds: string[],
  event: ChatStreamEvent
): void {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  for (const userId of uniqueIds) {
    emitter.emit(channelKey(tenantId, userId), event);
  }
}

export function subscribeChatEvents(
  tenantId: string,
  userId: string,
  listener: (event: ChatStreamEvent) => void
): () => void {
  const key = channelKey(tenantId, userId);
  emitter.on(key, listener);
  return () => {
    emitter.off(key, listener);
  };
}
