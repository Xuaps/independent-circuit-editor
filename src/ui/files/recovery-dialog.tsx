import { useEffect, useId, useRef } from 'react';
import type { Project } from '../../core/domain/types';
import type { EditorLanguage } from '../locale/preference';
import { fileCopy } from './copy';

/** The decision stays on the native top layer, never in the project-bar flex layout. */
export function RecoveryDialog({ project, busy, error, language, restore, discard }: {
  project: Project | 'corrupt'; busy: boolean; error: string; language: EditorLanguage;
  restore(): void; discard(): void;
}) {
  const copy = fileCopy[language].recovery;
  const dialog = useRef<HTMLDialogElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const title = useId(), description = useId();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // Initial focus is informative, not a preselected destructive action.
    heading.current?.focus();
    return () => { if (element.open) element.close(); };
  }, []);
  return <dialog ref={dialog} className="recovery-dialog" aria-labelledby={title} aria-describedby={description} aria-modal="true"
    onCancel={event => event.preventDefault()}
    onKeyDown={event => {
      if (event.key !== 'Tab') return;
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const index = buttons.findIndex(button => button === document.activeElement);
      if (!buttons.length) { event.preventDefault(); heading.current?.focus(); }
      else if (event.shiftKey && index <= 0) { event.preventDefault(); buttons.at(-1)!.focus(); }
      else if (!event.shiftKey && (index < 0 || index === buttons.length - 1)) { event.preventDefault(); buttons[0]!.focus(); }
    }}>
    <p className="recovery-eyebrow">{copy.eyebrow}</p>
    <h2 id={title} ref={heading} tabIndex={-1}>{project === 'corrupt' ? copy.corruptTitle : copy.restoreTitle}</h2>
    <div id={description}>
      {project === 'corrupt' ? <p>{copy.corruptDetail}</p> : <>
        <p>{copy.restoreDetail}</p>
        <dl className="recovery-summary"><div><dt>{copy.design}</dt><dd>{project.title}</dd></div><div><dt>{copy.revision}</dt><dd>{project.revision}</dd></div><div><dt>{copy.symbols}</dt><dd>{project.sheets.reduce((count, sheet) => count + sheet.instances.length, 0)}</dd></div></dl>
      </>}
      <p className="recovery-note">{copy.note}</p>
    </div>
    {error && <p role="alert" className="recovery-error">{error}</p>}
    {busy && <p role="status">{copy.busy}</p>}
    <div className="recovery-actions"><button type="button" className="primary" disabled={project === 'corrupt' || busy} onClick={restore}>{copy.restore}</button><button type="button" disabled={busy} onClick={discard}>{copy.discard}</button></div>
    <p className="recovery-choice-note">{copy.choiceNote}</p>
  </dialog>;
}
