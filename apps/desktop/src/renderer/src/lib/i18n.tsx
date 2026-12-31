import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { en, messages as zh, type Language, type Messages } from '@agentgo/i18n';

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

/** Read the current table; an explicit override supports transitional props. */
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
