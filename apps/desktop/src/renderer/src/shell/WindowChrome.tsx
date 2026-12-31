import { useEffect, useState, type ReactNode } from 'react';
import { useMessages } from '../lib/i18n.js';
import { isWindowsPlatform } from './layout.js';

function ControlIcon({ children }: { children: ReactNode }): React.ReactElement {
  return (
    <svg
      className="window-control-icon"
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/**
 * Windows uses a frameless main window with a WeChat-style flat title bar;
 * other platforms keep their existing native chrome untouched.
 */
export function WindowChrome({ children }: { children: ReactNode }): React.ReactElement {
  if (!isWindowsPlatform()) return <>{children}</>;
  return (
    <div className="window-frame">
      <WindowTitlebar />
      <div className="window-body">{children}</div>
    </div>
  );
}

function WindowTitlebar(): React.ReactElement {
  const labels = useMessages().desktop.shell;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const control = window.agentgo?.windowControl;
    if (control === undefined) return;
    let active = true;
    void control
      .isMaximized?.()
      .then((value) => {
        if (active) setMaximized(value);
      })
      .catch(() => undefined);
    const unsubscribe = control.onMaximizedChange?.((value) => setMaximized(value));
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const control = window.agentgo?.windowControl;

  return (
    <header className="window-titlebar" data-testid="window-titlebar">
      <div className="window-controls" data-testid="window-controls">
        <button
          type="button"
          className="window-control-btn"
          aria-label={labels.minimizeWindow}
          title={labels.minimizeWindow}
          onClick={() => control?.minimize()}
        >
          <ControlIcon>
            <path d="M1.5 6.5h9" />
          </ControlIcon>
        </button>
        <button
          type="button"
          className="window-control-btn"
          aria-label={maximized ? labels.restoreWindow : labels.maximizeWindow}
          title={maximized ? labels.restoreWindow : labels.maximizeWindow}
          onClick={() => control?.toggleMaximize()}
        >
          <ControlIcon>
            {maximized ? (
              <>
                <path d="M4.5 4.5V2.5h5v5h-2" />
                <rect x="2.5" y="4.5" width="5" height="5" />
              </>
            ) : (
              <rect x="1.5" y="1.5" width="9" height="9" />
            )}
          </ControlIcon>
        </button>
        <button
          type="button"
          className="window-control-btn window-control-close"
          aria-label={labels.closeWindow}
          title={labels.closeWindow}
          onClick={() => control?.close()}
        >
          <ControlIcon>
            <path d="m1.5 1.5 9 9M10.5 1.5l-9 9" />
          </ControlIcon>
        </button>
      </div>
    </header>
  );
}
