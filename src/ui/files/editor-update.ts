import { useEffect, useRef, useState } from 'react';

type CheckStatus = 'idle' | 'checking' | 'complete' | 'unavailable';
type OfflineStatus = { kind: 'pending' | 'ready' } | { kind: 'unavailable'; detail: string };

export function useEditorUpdate() {
  const [offline, setOffline] = useState<OfflineStatus>({ kind: 'pending' });
  const [updateReady, setUpdateReady] = useState(false);
  const [checkStatus, setCheckStatus] = useState<CheckStatus>('idle');
  const checkRegistration = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    const container = navigator.serviceWorker;
    const rootScope = new URL('/', window.location.href).href;
    let alive = true, offlineReady = false;
    let registration: ServiceWorkerRegistration | null = null;
    let observedWorkers = new Set<ServiceWorker>();

    function observeRegistration() {
      if (!registration) return;
      const { active, installing, waiting } = registration;
      const controller = container.controller;
      // Track the current candidates (and activation of the matching controller), not past workers.
      const workers = new Set([installing, waiting, controller === active ? controller : null].filter(worker => worker !== null));
      for (const worker of observedWorkers) if (!workers.has(worker)) worker.removeEventListener('statechange', observeRegistration);
      for (const worker of workers) if (!observedWorkers.has(worker)) worker.addEventListener('statechange', observeRegistration);
      observedWorkers = workers;
      setUpdateReady(controller !== null && controller === active && controller.state === 'activated' &&
        waiting !== null && waiting !== controller && waiting.state === 'installed');
    }

    function reportOfflineReady() {
      if (offlineReady && container.controller) setOffline({ kind: 'ready' });
    }

    function controllerChanged() {
      observeRegistration();
      reportOfflineReady();
    }

    container.addEventListener('controllerchange', controllerChanged);
    container.register('/service-worker.js').then(async registered => {
      if (!alive) return;
      if (registered.scope === rootScope) {
        registration = registered;
        registered.addEventListener('updatefound', observeRegistration);
        observeRegistration();
        let checking = false;
        checkRegistration.current = async () => {
          if (checking) return;
          checking = true;
          setCheckStatus('checking');
          try {
            await registered.update();
            if (!alive) return;
            observeRegistration();
            setCheckStatus('complete');
          } catch {
            if (alive) setCheckStatus('unavailable');
          } finally { checking = false; }
        };
      }
      await container.ready;
      if (alive) {
        offlineReady = true;
        reportOfflineReady();
      }
    }).catch(error => { if (alive) setOffline({ kind: 'unavailable', detail: String(error) }); });

    return () => {
      alive = false;
      checkRegistration.current = null;
      container.removeEventListener('controllerchange', controllerChanged);
      registration?.removeEventListener('updatefound', observeRegistration);
      for (const worker of observedWorkers) worker.removeEventListener('statechange', observeRegistration);
    };
  }, []);

  function checkForUpdate() {
    if (checkRegistration.current) void checkRegistration.current();
    else setCheckStatus('unavailable');
  }

  return { offline, updateReady, checkStatus, checkForUpdate };
}
