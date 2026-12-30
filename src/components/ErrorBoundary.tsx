import type { ErrorInfo, ReactNode } from 'react';
import { Component, useSyncExternalStore } from 'react';
import { appBasePath, usesHashRouting } from '@/lib/routeCanon';
import { isBrowserOnline, urlCarriesAuthCallback } from '@/lib/offlineRuntime';
import { trackRuntimeEvent } from '@/lib/runtimeEvents';
import { useCloudStore } from '@/store/useCloudStore';

type ErrorBoundaryProps = {
  children: ReactNode;
};

type ErrorBoundaryState = {
  error?: Error;
};

function watchConnection(notify: () => void) {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => {
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
  };
}

function RecoveryControls({ assetFailure }: { assetFailure: boolean }) {
  const online = useSyncExternalStore(watchConnection, isBrowserOnline, () => true);
  // A full navigation starts with the current app shell, bypassing React's
  // rejected lazy import. Never redirect sign-in links or buyer credentials.
  const canReturnHome =
    assetFailure &&
    online &&
    !usesHashRouting() &&
    !urlCarriesAuthCallback(window.location.href) &&
    window.location.pathname.startsWith(appBasePath + '/') &&
    !/^[/]app[/]($|login|setup|reset-password|verify|profiles)([/]|$)/.test(window.location.pathname);
  return (
    <>
      {!online && (
        <p className="app-error-panel__copy" role="status">
          Reconnect to the internet to reload.
        </p>
      )}
      <div className="app-error-actions">
        <button type="button" disabled={!online} onClick={() => window.location.reload()}>
          Reload app
        </button>
        {canReturnHome && <a href={appBasePath}>Open Home</a>}
      </div>
    </>
  );
}

class ErrorBoundaryImpl extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {};

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('XBAR UI error boundary', error, errorInfo);
    void trackRuntimeEvent({
      workspaceId: useCloudStore.getState().workspaceId,
      eventName: 'ui.error_boundary',
      severity: 'error',
      payload: {
        message: error.message,
        stack: error.stack ?? '',
        componentStack: errorInfo.componentStack,
      },
    });
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    const screenLoadFailed =
      /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS for|ChunkLoadError|Loading chunk \S+ failed/i.test(
        this.state.error.message,
      );

    return (
      <div className="app-error-shell">
        <div className="app-error-panel" role="alert">
          <img
            src={import.meta.env.BASE_URL + 'brand/xbar-original-lockup-480.png'}
            width="168"
            height="94"
            alt="XBAR"
          />
          <h1 className="app-error-panel__title">
            {screenLoadFailed ? 'This screen could not load' : 'This screen hit a runtime problem'}
          </h1>
          <p className="app-error-panel__copy">
            Reloading does not clear saved workspace data. Any unsaved edits on this screen may be lost.
          </p>
          <RecoveryControls assetFailure={screenLoadFailed} />
          <details className="app-error-panel__message">
            <summary>Technical details</summary>
            <p>{this.state.error.message}</p>
          </details>
        </div>
      </div>
    );
  }
}

export default ErrorBoundaryImpl;
