import React, { Component, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { MonitorPlay, Sliders, Columns2, AlertTriangle, RefreshCw } from 'lucide-react';
import { APP_NAME_ZH, APP_NAME_EN, type StageUrlOptions } from '@livestock/shared';
import { StageApp } from './stage/StageApp';
import { buildStageQueryString, parseStageUrlOptions } from './stage/formatters';

const LazyConsoleApp = React.lazy(() => import('./console/ConsoleApp'));

export type AppRouteMode = 'stage' | 'console' | 'studio';

function resolveRouteMode(pathname: string, search: string): AppRouteMode {
  const params = new URLSearchParams(search);
  const modeParam = params.get('mode')?.toLowerCase();
  if (modeParam === 'console') return 'console';
  if (modeParam === 'studio') return 'studio';
  if (modeParam === 'stage') return 'stage';

  const cleanPath = pathname.replace(/\/+$/, '').toLowerCase();
  if (cleanPath === '/console') return 'console';
  if (cleanPath === '/studio') return 'studio';
  return 'stage';
}

interface ErrorBoundaryProps {
  fallbackTitle: string;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class ModuleErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || '组件加载失败',
    };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-[#080c18] p-8 text-center text-slate-200">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-rose-500/40 bg-rose-500/15 text-rose-400">
            <AlertTriangle className="h-7 w-7" />
          </div>
          <div className="space-y-1">
            <h2 className="text-lg font-bold tracking-tight text-white">
              {this.props.fallbackTitle}
            </h2>
            <p className="max-w-md text-sm text-slate-400">{this.state.errorMessage}</p>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center gap-2 rounded-lg border border-sky-400/40 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-200 transition hover:bg-sky-500/30"
          >
            <RefreshCw className="h-4 w-4" />
            重新加载
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function ConsoleLoadingFallback() {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#0b1020] text-slate-300">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
      <span className="text-sm font-medium tracking-wide text-slate-400">
        正在加载主播导播中控台…
      </span>
    </div>
  );
}

export default function App() {
  const [locationState, setLocationState] = useState(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
  }));

  useEffect(() => {
    const onPopState = () => {
      setLocationState({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const routeMode = useMemo(
    () => resolveRouteMode(locationState.pathname, locationState.search),
    [locationState.pathname, locationState.search]
  );

  const stageOptions = useMemo(
    () => parseStageUrlOptions(locationState.search),
    [locationState.search]
  );

  // Sync root document background mode strictly (transparent / chroma / dark)
  useEffect(() => {
    const docEl = document.documentElement;
    const bodyEl = document.body;
    docEl.classList.remove('bg-mode-dark', 'bg-mode-transparent', 'bg-mode-chroma');
    bodyEl.classList.remove('bg-mode-dark', 'bg-mode-transparent', 'bg-mode-chroma');

    const activeBg = routeMode === 'stage' ? stageOptions.bg : 'dark';
    const cls =
      activeBg === 'transparent'
        ? 'bg-mode-transparent'
        : activeBg === 'chroma'
          ? 'bg-mode-chroma'
          : 'bg-mode-dark';
    docEl.classList.add(cls);
    bodyEl.classList.add(cls);
  }, [routeMode, stageOptions.bg]);

  const navigateTo = useCallback((mode: AppRouteMode, nextStageOpts?: StageUrlOptions) => {
    const path = mode === 'stage' ? '/stage' : mode === 'console' ? '/console' : '/studio';
    const query =
      mode === 'stage' && nextStageOpts ? `?${buildStageQueryString(nextStageOpts)}` : '';
    const nextUrl = `${path}${query}`;
    window.history.pushState({}, '', nextUrl);
    setLocationState({ pathname: path, search: query });
  }, []);

  const updateStageOptions = useCallback(
    (patch: Partial<StageUrlOptions>) => {
      const merged: StageUrlOptions = { ...stageOptions, ...patch };
      const query = `?${buildStageQueryString(merged)}`;
      const path = routeMode === 'studio' ? '/studio' : '/stage';
      window.history.replaceState({}, '', `${path}${query}`);
      setLocationState({ pathname: path, search: query });
    },
    [routeMode, stageOptions]
  );

  if (routeMode === 'console') {
    return (
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#0b1020]">
        <ModuleErrorBoundary fallbackTitle="导播中控台加载异常">
          <Suspense fallback={<ConsoleLoadingFallback />}>
            <LazyConsoleApp compact={false} />
          </Suspense>
        </ModuleErrorBoundary>
      </div>
    );
  }

  if (routeMode === 'studio') {
    const studioStageOptions: StageUrlOptions = {
      ...stageOptions,
      layout: 'vertical',
      bg: stageOptions.bg === 'chroma' ? 'chroma' : 'dark',
      obs: false,
    };

    return (
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#070b15] text-slate-100">
        {/* Streamlined Studio Top Bar */}
        <header className="flex h-10 shrink-0 items-center justify-between border-b border-slate-800/90 bg-[#0b1020]/95 px-3.5 backdrop-blur">
          <div className="flex items-center gap-2.5">
            <div className="flex h-6 w-6 items-center justify-center rounded-md bg-gradient-to-br from-[#ff3b4e] to-[#ffd166] text-[11px] font-black text-slate-950 shadow shadow-rose-500/30">
              斗
            </div>
            <span className="text-sm font-black tracking-wide text-white">{APP_NAME_ZH}</span>
            <span className="hidden text-[10px] font-bold tracking-wider text-sky-400/90 uppercase sm:inline">
              {APP_NAME_EN} · STUDIO
            </span>
          </div>

          <nav className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/80 p-0.5">
            <button
              type="button"
              onClick={() => navigateTo('stage', stageOptions)}
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 text-[11px] font-semibold text-slate-300 transition hover:bg-slate-800 hover:text-white"
            >
              <MonitorPlay className="h-3 w-3 text-rose-400" />
              全屏舞台
            </button>
            <button
              type="button"
              onClick={() => navigateTo('studio')}
              className="inline-flex items-center gap-1 rounded-md bg-gradient-to-r from-rose-500/25 to-sky-500/25 px-2.5 py-0.5 text-[11px] font-bold text-white ring-1 ring-sky-400/40"
            >
              <Columns2 className="h-3 w-3 text-sky-300" />
              分屏联调
            </button>
            <button
              type="button"
              onClick={() => navigateTo('console')}
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 text-[11px] font-semibold text-slate-300 transition hover:bg-slate-800 hover:text-white"
            >
              <Sliders className="h-3 w-3 text-amber-400" />
              独立中控
            </button>
          </nav>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => updateStageOptions({ safezone: !stageOptions.safezone })}
              className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                stageOptions.safezone
                  ? 'border-amber-400/60 bg-amber-400/20 text-amber-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
              }`}
            >
              {stageOptions.safezone ? '✓ 安全区' : '安全区'}
            </button>
            <button
              type="button"
              onClick={() => updateStageOptions({ audio: !stageOptions.audio })}
              className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                stageOptions.audio
                  ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-500'
              }`}
            >
              {stageOptions.audio ? '🔊 音效开' : '🔇 静音'}
            </button>
          </div>
        </header>

        {/* Main Split Studio Workspace */}
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {/* Left: 9:16 Live Stage Phone Preview */}
          <section className="relative flex min-h-[380px] flex-col items-center justify-center border-b border-slate-800/80 bg-[radial-gradient(circle_at_50%_30%,rgba(56,189,248,0.08),transparent_65%),#060912] p-3 lg:w-[44%] lg:max-w-[540px] lg:min-w-[410px] lg:border-r lg:border-b-0">
            <div className="relative flex h-full w-full items-center justify-center">
              <StageApp
                options={studioStageOptions}
                studioPreview
                onChangeOptions={updateStageOptions}
                onNavigate={navigateTo}
              />
            </div>
          </section>

          {/* Right: Compact Host Director Console */}
          <section className="min-h-0 flex-1 overflow-hidden bg-[#0b1020]">
            <ModuleErrorBoundary fallbackTitle="分屏导播台加载异常">
              <Suspense fallback={<ConsoleLoadingFallback />}>
                <LazyConsoleApp compact />
              </Suspense>
            </ModuleErrorBoundary>
          </section>
        </div>
      </div>
    );
  }

  return (
    <StageApp
      options={stageOptions}
      onChangeOptions={updateStageOptions}
      onNavigate={navigateTo}
    />
  );
}
