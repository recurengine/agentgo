import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactElement,
  type ReactNode,
} from 'react';

/** 返回动作的层级优先级：数值越大越先执行。 */
export const BACK_ACTION_PRIORITY = {
  /** 主导航逐级回退（会话详情、项目详情、设置分组等）。 */
  shell: 10,
  /** 会话内的变更/文件视图：返回聊天视图。 */
  sessionTab: 15,
  /** 会话内的视图菜单。 */
  viewMenu: 20,
  /** 会话内的文件/变更预览页。 */
  preview: 30,
} as const;

export interface BackActionOptions {
  /** 动作当前是否可达；false 时不注册。 */
  enabled: boolean;
  /** 数值越大越先执行；内层页面应高于外层。 */
  priority: number;
}

export interface BackActions {
  /** 注册返回动作，返回幂等的注销函数。 */
  register(handler: () => void, priority: number): () => void;
  /** 执行优先级最高（同优先级取最新）的动作；没有动作时返回 false。 */
  dispatch(): boolean;
  /** 当前最高优先级；没有注册动作时返回 null。 */
  topPriority(): number | null;
}

interface BackActionEntry {
  seq: number;
  priority: number;
  handler: () => void;
}

/** 创建返回动作注册表；手势返回与系统返回共用同一份层级判定。 */
export function createBackActions(): BackActions {
  const entries: BackActionEntry[] = [];
  let nextSeq = 1;
  const topEntry = (): BackActionEntry | null => {
    let best: BackActionEntry | null = null;
    for (const entry of entries) {
      if (
        best === null ||
        entry.priority > best.priority ||
        (entry.priority === best.priority && entry.seq > best.seq)
      ) {
        best = entry;
      }
    }
    return best;
  };
  return {
    register(handler, priority) {
      const entry: BackActionEntry = { seq: nextSeq, priority, handler };
      nextSeq += 1;
      entries.push(entry);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const index = entries.indexOf(entry);
        if (index >= 0) entries.splice(index, 1);
      };
    },
    dispatch() {
      const best = topEntry();
      if (best === null) return false;
      best.handler();
      return true;
    },
    topPriority() {
      return topEntry()?.priority ?? null;
    },
  };
}

const BackActionsContext = createContext<BackActions | null>(null);

export interface BackActionsProviderProps {
  value: BackActions;
  children: ReactNode;
}

export function BackActionsProvider({
  value,
  children,
}: BackActionsProviderProps): ReactElement {
  return (
    <BackActionsContext.Provider value={value}>
      {children}
    </BackActionsContext.Provider>
  );
}

/**
 * 把当前页面的返回动作注册到最近的注册表。没有 Provider 时退化为 no-op，
 * 让独立渲染页面组件的既有测试不依赖 App 外壳。
 */
export function useRegisterBackAction(
  handler: () => void,
  { enabled, priority }: BackActionOptions,
): void {
  const registry = useContext(BackActionsContext);
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => {
    if (registry === null || !enabled) return;
    return registry.register(() => handlerRef.current(), priority);
  }, [registry, enabled, priority]);
}
