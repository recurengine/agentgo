import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  RefObject,
} from 'react';
import { Icon } from './icons.js';
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, isMacPlatform } from './layout.js';
import { NAV, type NavKey } from './nav.js';

export interface AppShellLabels {
  nav: Record<NavKey, string>;
  closeWindow: string;
  minimizeWindow: string;
  maximizeWindow: string;
  resizeSidebar: string;
  mainNavigation: string;
  login: string;
  account: string;
}

export interface AppShellProps {
  appRef: RefObject<HTMLDivElement | null>;
  wide: boolean;
  nav: NavKey;
  labels: AppShellLabels;
  loggedIn: boolean;
  userLabel: string;
  userInitial: string;
  onNavigate: (key: NavKey) => void;
  onAccountClick: () => void;
  showSidebar: boolean;
  sidebarWidth: number | null;
  onResizerPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizerPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizerPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizerPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizerKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onResizerDoubleClick: () => void;
  contentHead: ReactNode;
  list: ReactNode;
  detail: ReactNode;
  overlays: ReactNode;
}

export function AppShell({
  appRef,
  wide,
  nav,
  labels,
  loggedIn,
  userLabel,
  userInitial,
  onNavigate,
  onAccountClick,
  showSidebar,
  sidebarWidth,
  onResizerPointerDown,
  onResizerPointerMove,
  onResizerPointerUp,
  onResizerPointerCancel,
  onResizerKeyDown,
  onResizerDoubleClick,
  contentHead,
  list,
  detail,
  overlays,
}: AppShellProps): React.ReactElement {
  return (
    <div className={wide ? 'app is-wide' : 'app'} data-testid="app" ref={appRef}>
      <nav className="rail" aria-label={labels.mainNavigation}>
        {isMacPlatform && (
          <div className="traffic-lights" data-testid="window-controls">
            <button
              type="button"
              className="traffic-light traffic-light-close"
              aria-label={labels.closeWindow}
              title={labels.closeWindow}
              onClick={() => window.agentgo.windowControl.close()}
            >
              <Icon name="x" />
            </button>
            <button
              type="button"
              className="traffic-light traffic-light-minimize"
              aria-label={labels.minimizeWindow}
              title={labels.minimizeWindow}
              onClick={() => window.agentgo.windowControl.minimize()}
            >
              <Icon name="minus" />
            </button>
            <button
              type="button"
              className="traffic-light traffic-light-maximize"
              aria-label={labels.maximizeWindow}
              title={labels.maximizeWindow}
              onClick={() => window.agentgo.windowControl.toggleMaximize()}
            >
              <Icon name="plus" />
            </button>
          </div>
        )}
        <div className="rail-nav">
          {NAV.map((key) => (
            <button
              key={key}
              type="button"
              data-testid={`nav-${key}`}
              className={nav === key ? 'rail-btn is-active' : 'rail-btn'}
              aria-label={labels.nav[key]}
              aria-current={nav === key ? 'page' : undefined}
              onClick={() => onNavigate(key)}
            >
              <Icon name={key} />
              <span className="rail-tip">{labels.nav[key]}</span>
            </button>
          ))}
        </div>
        <div className="rail-foot">
          <button
            type="button"
            className="rail-avatar"
            data-testid="rail-avatar"
            aria-label={!loggedIn ? labels.login : labels.account}
            title={userLabel || (!loggedIn ? labels.login : labels.account)}
            onClick={onAccountClick}
          >
            {userInitial === '' ? <Icon name="user" /> : userInitial}
          </button>
        </div>
      </nav>
      {showSidebar && (
      <aside className="list-pane" data-testid="list-pane">
        {list}
      </aside>
      )}
      {showSidebar && (
      <div
        className="pane-resizer"
        data-testid="pane-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={labels.resizeSidebar}
        aria-valuemin={SIDEBAR_MIN_WIDTH}
        aria-valuemax={SIDEBAR_MAX_WIDTH}
        aria-valuenow={sidebarWidth ?? undefined}
        tabIndex={0}
        onPointerDown={onResizerPointerDown}
        onPointerMove={onResizerPointerMove}
        onPointerUp={onResizerPointerUp}
        onPointerCancel={onResizerPointerCancel}
        onKeyDown={onResizerKeyDown}
        onDoubleClick={onResizerDoubleClick}
      />
      )}
      <main className="detail-pane">
        <header className="content-head">{contentHead}</header>
        {detail}
      </main>
      {overlays}
    </div>
  );
}
