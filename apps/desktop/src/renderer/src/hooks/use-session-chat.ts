import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import { isChatNearBottom } from '../lib/chat-scroll.js';
import { initialSessionState, type SessionViewState } from '../lib/session-store.js';
import type { SessionTab } from '../sessions/types.js';

export interface UseSessionChatOptions {
  client: DaemonClient | null;
  selected: string | null;
  visible: boolean;
  tab: SessionTab;
}

export interface SessionChatController {
  chat: SessionViewState;
  setChat: Dispatch<SetStateAction<SessionViewState>>;
  lastSeqRef: MutableRefObject<number>;
  scrollRef: MutableRefObject<HTMLDivElement | null>;
  stickToBottomRef: MutableRefObject<boolean>;
  lastScrollTopRef: MutableRefObject<number>;
  onScroll: () => void;
  showScrollToBottom: boolean;
  scrollToBottom: () => void;
  interrupt: () => Promise<void>;
  respondPermission: (allow: boolean) => Promise<void>;
  respondPlanApproval: (
    approvalId: string,
    optionId: string,
    feedback: string,
  ) => Promise<void>;
}

/**
 * Owns the rendered conversation state for the selected session, including
 * cursor tracking, scroll anchoring and permission/interrupt actions. The
 * sync subscription lives in `useSessionSync` so it can depend on catalogs.
 */
export function useSessionChat({
  client,
  selected,
  visible,
  tab,
}: UseSessionChatOptions): SessionChatController {
  const [chat, setChat] = useState<SessionViewState>(() => initialSessionState());
  const lastSeqRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const showScrollToBottomRef = useRef(false);
  const updateShowScrollToBottom = useCallback((next: boolean): void => {
    if (showScrollToBottomRef.current === next) return;
    showScrollToBottomRef.current = next;
    setShowScrollToBottom(next);
  }, []);

  useEffect(() => {
    lastSeqRef.current = chat.lastSeq;
  }, [chat.lastSeq]);

  const scrollToBottom = useCallback((): void => {
    const element = scrollRef.current;
    if (element === null) return;
    stickToBottomRef.current = true;
    element.scrollTop = element.scrollHeight;
    lastScrollTopRef.current = element.scrollTop;
    updateShowScrollToBottom(false);
  }, [updateShowScrollToBottom]);

  const onScroll = (): void => {
    const element = scrollRef.current;
    if (element === null) return;
    const top = element.scrollTop;
    const previousTop = lastScrollTopRef.current;
    lastScrollTopRef.current = top;
    if (isChatNearBottom(element)) {
      stickToBottomRef.current = true;
      updateShowScrollToBottom(false);
    } else if (top < previousTop - 1) {
      // 只有相对上次观测的真实上移才算用户离开底部；虚拟化测量或布局
      // 调整导致的滚动事件仍携带旧位置，不能清除跟随意图。
      stickToBottomRef.current = false;
      updateShowScrollToBottom(true);
    }
  };

  // Opening or switching chats, and returning from files/changes, always
  // lands on the latest message.
  useLayoutEffect(() => {
    if (!visible || tab !== 'chat') return;
    scrollToBottom();
  }, [visible, selected, tab, scrollToBottom]);

  // Follow new messages and streaming deltas only while the user is at the
  // bottom. Virtualized measurement re-anchoring lives in VirtualTranscript so
  // it runs on list attach/measure instead of on every unrelated render.
  useLayoutEffect(() => {
    if (!stickToBottomRef.current) return;
    scrollToBottom();
  }, [
    chat.items,
    chat.streamingId,
    chat.permission,
    chat.planApproval,
    chat.notice,
    chat.status,
    scrollToBottom,
  ]);

  const interrupt = async (): Promise<void> => {
    if (client === null || selected === null) return;
    await client.interruptTurn({ sessionId: selected });
  };

  const respondPermission = async (allow: boolean): Promise<void> => {
    if (client === null || selected === null || chat.permission === null) return;
    const permissionId = chat.permission.permissionId;
    await client.respondPermission({
      sessionId: selected,
      permissionId,
      allow,
    });
    // 解禁一个权限后 agent 可能立刻发出下一个权限请求；只清除本次响应的那张卡，
    // 避免把 RPC 回包前已到达的新权限请求抹掉。
    setChat((previous) =>
      previous.permission?.permissionId === permissionId
        ? { ...previous, permission: null }
        : previous,
    );
  };

  const respondPlanApproval = async (
    approvalId: string,
    optionId: string,
    feedback: string,
  ): Promise<void> => {
    if (client === null || selected === null) return;
    const result = await client.respondPlanApproval({
      sessionId: selected,
      approvalId,
      optionId,
      feedback,
    });
    if (!result.accepted && result.error.length > 0) {
      throw new Error(result.error);
    }
  };

  return {
    chat,
    setChat,
    lastSeqRef,
    scrollRef,
    stickToBottomRef,
    lastScrollTopRef,
    onScroll,
    showScrollToBottom,
    scrollToBottom,
    interrupt,
    respondPermission,
    respondPlanApproval,
  };
}
