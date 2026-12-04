import { RecoveryDialog } from './recovery-dialog';
import { useEditorUpdate } from './editor-update';
import { parseSourceRevision } from './source-revision';
import { useEffect, useId, useRef, useState } from 'react';
import type { Project } from '../../core/domain/types';
import type { EditorClient, FileTransaction } from '../editor/application';
import { browserFiles, canonical, readFile, safeName, writeConfirmed, type WriteHandle } from '../../hosts/browser/files';
import { CorruptRecoveryError, RECOVERY_KEY, RecoveryStore } from '../../hosts/browser/recovery';
import type { EditorLanguage } from '../locale/preference';
import { fileCopy, fileNoticeNeedsAttention, fileNoticeText, readReplacementChoice, replacementPrompt, type FileNotice } from './copy';
import { exportSvg, PrintDesign } from '../export/design';
import { download } from '../../hosts/browser/files';

const sourceRevision = parseSourceRevision(import.meta.env.VITE_EDITOR_SOURCE_REVISION);

export function FilePanel({ client, language, lock, replaced }: { client: EditorClient; language: EditorLanguage; lock(value: boolean): void; replaced(): void }) {
  const copy = fileCopy[language];
  const [adapter] = useState(browserFiles), [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<FileNotice>({ kind: 'initial' });
  const [pending, setPending] = useState<Project | 'corrupt' | null>(null);
  const [recoveryError, setRecoveryError] = useState<FileNotice | null>(null);
  const { offline, updateReady, checkStatus, checkForUpdate } = useEditorUpdate();
  const [updateGuidanceOpen, setUpdateGuidanceOpen] = useState(false);
  const updateGuidanceId = useId(), updateGuidanceButton = useRef<HTMLButtonElement>(null);
  const updateActionsBlocked = busy || !!pending;
  const showUpdateGuidance = updateGuidanceOpen && !updateActionsBlocked;
  const checkMessage = checkStatus === 'checking' ? copy.checkingUpdate
    : checkStatus === 'unavailable' ? copy.updateUnavailable
    : checkStatus === 'complete' && !updateReady ? copy.noUpdate : '';
  const offlineMessage = offline.kind === 'unavailable' ? `${copy.offlineUnavailable}: ${offline.detail}`
    : offline.kind === 'ready' ? copy.offlineReady : copy.offlinePending;
  useEffect(() => {
    if (updateActionsBlocked || !updateReady) setUpdateGuidanceOpen(false);
  }, [updateActionsBlocked, updateReady]);
  const resolving = useRef(false), hadPending = useRef(false), newButton = useRef<HTMLButtonElement>(null);
  const state = useRef({ confirmed: false, handle: null as WriteHandle | null, generation: 0, paused: true, last: '', timer: 0, recovery: null as RecoveryStore | null, foreign: false });
  const input = useRef<HTMLInputElement>(null);
  const [print, setPrint] = useState(false);
  const { mode, dirty } = client.getSnapshot(), running = mode !== 'Editing';
  const saveStatus = busy ? copy.busy : dirty ? copy.unsaved : state.current.confirmed ? copy.confirmed : copy.notConfirmed;
  useEffect(() => {
    if (pending) hadPending.current = true;
    else if (hadPending.current && !busy) { hadPending.current = false; newButton.current?.focus(); }
  }, [pending, busy]);
  useEffect(() => {
    const s = state.current;
    try { s.recovery = new RecoveryStore(window.localStorage); const record = s.recovery.read(); setPending(record); s.paused = !!record; lock(!!record); }
    catch (e) { setMessage({ kind: 'unavailable', detail: String(e) }); if (e instanceof CorruptRecoveryError) { setPending('corrupt'); lock(true); } else { s.paused = false; lock(false); } }
    let lastObservedDesign = client.getSnapshot().design;
    const schedule = () => {
      const view = client.getSnapshot();
      // Runtime publications reuse the immutable design and must not move its recovery deadline.
      if (view.design === lastObservedDesign) return;
      lastObservedDesign = view.design;
      clearTimeout(s.timer);
      if (s.paused || s.foreign) return;
      const text = canonical(view.design);
      if (text === s.last) return;
      const generation = s.generation;
      s.timer = window.setTimeout(() => {
        if (generation !== s.generation || s.paused || s.foreign) return;
        try { s.recovery?.write(view.design); if (!view.dirty && s.confirmed) s.recovery?.clearMatching(view.design); s.last = text; }
        catch (e) { setMessage({ kind: 'unavailableEditing', detail: String(e) }); }
      }, 300);
    };
    const unsubscribe = client.subscribe(schedule);
    const unload = (event: BeforeUnloadEvent) => { if (client.getSnapshot().dirty || !s.confirmed) { event.preventDefault(); event.returnValue = ''; } };
    const foreign = (event: StorageEvent) => { if (event.key === RECOVERY_KEY) { s.foreign = true; clearTimeout(s.timer); setMessage({ kind: 'foreign' }); setRecoveryError({ kind: 'foreignLocked' }); } };
    window.addEventListener('beforeunload', unload); window.addEventListener('storage', foreign);
    return () => { clearTimeout(s.timer); unsubscribe(); window.removeEventListener('beforeunload', unload); window.removeEventListener('storage', foreign); };
  }, [client, lock]);
  async function transaction(action: (port: FileTransaction) => Promise<void>) {
    if (busy) return;
    setBusy(true); lock(true); const s = state.current; clearTimeout(s.timer); s.paused = true;
    try { await client.fileTransaction(action); }
    catch (e) { setMessage({ kind: 'failed', detail: String(e) }); }
    finally { s.paused = false; setBusy(false); lock(false);
      // Capture the final design only; no old deferred timer may overwrite a replacement.
      try { const v = client.getSnapshot(); if (!s.foreign && (v.dirty || !s.confirmed)) { s.recovery?.write(v.design); s.last = canonical(v.design); } }
      catch (e) { setMessage(previous => ({ ...previous, warning: { kind: 'unavailable', detail: String(e) } })); }
    }
  }
  async function save(port: FileTransaction): Promise<boolean> {
    const s = state.current, project = port.design(), text = canonical(project);
    if (!adapter.pickSave) { adapter.download(text, safeName(project.title)); setMessage({ kind: 'downloaded' }); return false; }
    const handle = s.handle ?? await adapter.pickSave();
    try { if (!s.foreign) s.recovery?.write(project); } catch { /* Explicit save remains usable if recovery is unavailable. */ }
    await writeConfirmed(handle, text); // Close is the sole confirmation point, while authoring is locked.
    s.handle = handle; s.confirmed = true; port.confirmSaved();
    let warning: FileNotice['warning'];
    try { if (!s.foreign) s.recovery?.clearMatching(project); } catch (e) { warning = { kind: 'cleanupFailed', detail: String(e) }; }
    setMessage({ kind: 'saved', detail: handle.name, warning }); return true;
  }
  async function guard(port: FileTransaction) {
    if (!client.getSnapshot().dirty && state.current.confirmed) return true;
    const { message, defaultValue } = replacementPrompt(language);
    const choice = readReplacementChoice(language, window.prompt(message, defaultValue));
    if (choice === 'discard') return true;
    if (choice === 'save') return save(port);
    setMessage({ kind: 'canceled' }); return false;
  }
  function replace(port: FileTransaction, project?: Project, recovered = false, handle: WriteHandle | null = null) {
    const s = state.current;
    // A successful Discard/validated replacement may discard only this app-owned record.
    port.replace(project); // Validate/install before touching any host association or recovery.
    let warning: FileNotice['warning'];
    if (!s.foreign && !recovered) { try { s.recovery?.discard(); } catch (e) { warning = { kind: 'oldRecoveryFailed', detail: String(e) }; } }
    s.generation++; s.handle = handle; s.confirmed = false; s.last = ''; replaced();
    setMessage(handle ? { kind: 'openedAssociated', detail: handle.name, warning } : { kind: recovered ? 'restored' : 'opened', warning });
  }
  async function restoreRecovery() {
    if (!pending || pending === 'corrupt' || resolving.current) return;
    const s = state.current;
    if (s.foreign) { setRecoveryError({ kind: 'foreignReload' }); return; }
    resolving.current = true; setBusy(true); setRecoveryError(null); clearTimeout(s.timer);
    // Unlike an ordinary file action, failure must keep both the pending decision and
    // its bytes. In particular, never run transaction()'s blank-design recovery write.
    try {
      await client.fileTransaction(async port => replace(port, pending, true));
      s.last = canonical(client.getSnapshot().design);
      s.paused = false; setPending(null); lock(false);
    } catch (error) {
      const outcome: FileNotice = { kind: 'restoreFailed', detail: String(error) };
      setRecoveryError(outcome); setMessage(outcome);
    } finally { resolving.current = false; setBusy(false); }
  }
  function discardRecovery() {
    if (resolving.current) return;
    const s = state.current;
    if (s.foreign) { setRecoveryError({ kind: 'foreignReload' }); return; }
    try {
      if (!s.recovery) throw new Error('Recovery storage unavailable');
      s.recovery.discard(); // ONLY this app's recovery key; an exception keeps the decision locked.
      s.last = canonical(client.getSnapshot().design); s.paused = false;
      setPending(null); setRecoveryError(null); lock(false); setMessage({ kind: 'discarded' });
    } catch (error) {
      const outcome: FileNotice = { kind: 'discardFailed', detail: String(error) };
      setRecoveryError(outcome); setMessage(outcome);
    }
  }
  async function open(file: File) { await transaction(async port => { const candidate = await readFile(file); if (await guard(port)) replace(port, candidate); }); }
  return <section className="file-panel" aria-label={copy.files}>
    {pending && <RecoveryDialog project={pending} busy={busy} language={language} error={recoveryError ? fileNoticeText(language, recoveryError) : ''} restore={() => void restoreRecovery()} discard={discardRecovery}/>}
    <fieldset className="file-commands" disabled={busy || !!pending}><legend>{copy.designFiles}{busy ? ` ${copy.authoringLocked}` : ''}</legend>
      <button ref={newButton} disabled={running} onClick={() => void transaction(async port => { if (await guard(port)) replace(port); })}>{copy.newDesign}</button>
      <button disabled={running} onClick={() => { if (adapter.pickOpen) void transaction(async port => { const handle = await adapter.pickOpen!(); const candidate = await readFile(await handle.getFile()); if (await guard(port)) replace(port, candidate, false, handle); }); else input.current?.click(); }}>{copy.open}</button><input className="file-input" ref={input} aria-label={copy.openCircuit} type="file" disabled={running} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void open(file); }}/>
      <button onClick={() => void transaction(async port => { await save(port); })}>{adapter.pickSave ? copy.save : copy.download}</button>
      <details name="command-menu" className="file-menu" onClick={event => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.open = false; }}><summary>{copy.moreFiles}</summary><div className="file-menu-content"><button disabled={running} onClick={() => void transaction(async port => { const response = await fetch('/selfhold.circuit.json'); if (!response.ok) throw new Error('Example unavailable'); const file = new File([await response.blob()], 'selfhold.circuit.json'); const p = await readFile(file); if (await guard(port)) replace(port, p); })}>{copy.example}</button>
      <button disabled={running} onClick={() => void transaction(async port => { const response = await fetch('/pushbutton-comparison.circuit.json'); if (!response.ok) throw new Error('Pushbutton comparison unavailable'); const file = new File([await response.blob()], 'pushbutton-comparison.circuit.json'); const p = await readFile(file); if (await guard(port)) replace(port, p); })}>{copy.pushbuttonExample}</button>
      <button disabled={running} onClick={() => void transaction(async port => { const response = await fetch('/relay-interlock.circuit.json'); if (!response.ok) throw new Error('Relay interlock lesson unavailable'); const file = new File([await response.blob()], 'relay-interlock.circuit.json'); const p = await readFile(file); if (await guard(port)) replace(port, p); })}>{copy.interlockExample}</button>
      <button disabled={running} onClick={() => void transaction(async port => { const response = await fetch('/timed-changeover.circuit.json'); if (!response.ok) throw new Error('Timed changeover lesson unavailable'); const file = new File([await response.blob()], 'timed-changeover.circuit.json'); const p = await readFile(file); if (await guard(port)) replace(port, p); })}>{copy.timedExample}</button>
      <button onClick={() => download(exportSvg(client.getSnapshot().design), safeName(client.getSnapshot().design.title, '.svg'), 'image/svg+xml')}>{copy.exportSvg}</button>
      <button onClick={() => setPrint(!print)}>{copy.printPreview}</button>{print && <button onClick={() => window.print()}>{copy.print}</button>}
      </div></details>
    </fieldset>
    <details name="command-menu" className="file-feedback">
      <summary>{saveStatus}{fileNoticeNeedsAttention(message) ? ` · ${copy.attention}` : ''}</summary>
      <div style={updateReady ? { top: '100%' } : undefined}>
        <p aria-live="polite" data-testid="file-status">{fileNoticeText(language, message)}</p><p>{offlineMessage}</p>
        <p>{copy.fileHelp}</p>
        <button type="button" disabled={updateActionsBlocked || checkStatus === 'checking'} onClick={checkForUpdate}>{copy.checkUpdate}</button>
        <div role="status">{!updateActionsBlocked && checkMessage}</div>
        {sourceRevision ? <>
          <p>{copy.sourceRevision} <a href={sourceRevision.href} target="_blank" rel="noopener noreferrer">{sourceRevision.short} ({copy.newTab})</a></p>
          <label className="file-source-revision">{copy.fullRevision}
            <input type="text" value={sourceRevision.full} readOnly spellCheck={false}/>
          </label>
        </> : <p>{copy.sourceUnavailable}</p>}
      </div>
    </details>
    {updateReady && <>
      <div className="file-commands">
        <small role="status"><strong>{copy.updateReady}</strong></small>
        <button type="button" ref={updateGuidanceButton} disabled={updateActionsBlocked} aria-expanded={showUpdateGuidance} aria-controls={updateGuidanceId} onClick={() => setUpdateGuidanceOpen(!updateGuidanceOpen)}>{copy.updateHow}</button>
      </div>
      <section className="file-commands" id={updateGuidanceId} aria-label={copy.updateGuidance} hidden={!showUpdateGuidance}>
        <div>
          <p>{copy.updateInstructions}</p>
          <button type="button" onClick={() => { setUpdateGuidanceOpen(false); updateGuidanceButton.current?.focus(); }}>{copy.keepWorking}</button>
        </div>
      </section>
    </>}
    <PrintDesign project={client.getSnapshot().design} visible={print}/>
  </section>;
}
