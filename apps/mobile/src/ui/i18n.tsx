import { createContext, useContext, useMemo, type ReactNode } from 'react';
import {
  buildRelativeTimeLabels,
  en,
  messages as zh,
  type Language,
  type Messages,
  type RelativeTimeLabels,
} from '@agentgo/i18n';

export interface I18nContextValue {
  language: Language;
  messages: Messages;
}

const I18nContext = createContext<I18nContextValue>({
  language: 'zh-CN',
  messages: zh,
});

export function MessagesProvider({
  language,
  children,
}: {
  language: Language;
  children: ReactNode;
}): React.ReactElement {
  const value = useMemo<I18nContextValue>(
    () => ({ language, messages: language === 'en' ? en : zh }),
    [language],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useMessages(override?: Messages): Messages {
  const context = useContext(I18nContext);
  return override ?? context.messages;
}

export function useLanguage(): Language {
  return useContext(I18nContext).language;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

/** Relative-time callbacks bound to the current language. */
export function useRelativeTimeLabels(): RelativeTimeLabels {
  const language = useLanguage();
  const m = useMessages();
  return useMemo(
    () => buildRelativeTimeLabels(language, m.common.relativeTime),
    [language, m],
  );
}
