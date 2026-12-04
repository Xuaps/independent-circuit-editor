import type { EditorLanguage } from '../locale/preference';

const english = {
  guardWords: { save: 'Save', discard: 'Discard', cancel: 'Cancel' },
  guardPrompt: (save: string, discard: string, cancel: string) => `Unsaved or unconfirmed work. Type ${save}, ${discard}, or ${cancel}. Only APPLIED form changes are saved.`,
  files: 'Files and recovery',
  designFiles: 'Design files',
  authoringLocked: '— Busy: authoring locked',
  newDesign: 'New',
  open: 'Open',
  openCircuit: 'Open circuit file',
  save: 'Save',
  download: 'Download copy',
  moreFiles: 'More files',
  example: 'Load example',
  pushbuttonExample: 'Load pushbutton comparison',
  interlockExample: 'Load relay interlock lesson',
  timedExample: 'Load timed changeover lesson',
  exportSvg: 'Export design SVG',
  printPreview: 'Design print preview',
  print: 'Print design',
  busy: 'File action in progress',
  unsaved: 'Unsaved changes',
  confirmed: 'Confirmed saved',
  notConfirmed: 'Not confirmed saved',
  attention: 'Check file status',
  fileHelp: 'Only APPLIED forms are saved. Download is not confirmation. Design export/print clips to page; off-page data remains in project. Not certified physical scale. No user data uploaded.',
  offlineReady: 'Offline ready — cached production assets; updates activate after all tabs close',
  offlinePending: 'Offline cache not ready',
  offlineUnavailable: 'Offline cache unavailable',
  checkingUpdate: 'Checking for an editor update…',
  updateUnavailable: 'Couldn’t check for an editor update. You can keep working and try again when online.',
  noUpdate: 'No editor update is ready to open yet',
  checkUpdate: 'Check for editor update',
  sourceRevision: 'Source commit in this tab:',
  newTab: 'opens in a new tab',
  fullRevision: 'Full source commit',
  sourceUnavailable: 'Source commit in this tab: unavailable.',
  updateReady: 'Editor update ready',
  updateHow: 'How to update safely',
  updateGuidance: 'Editor update guidance',
  updateInstructions: 'Save your design or download and reopen the copy to verify it. Check for work you want to keep in every open editor tab or window. Close all tabs and windows for this editor, including this one, then reopen it online in your normal browser window. The editor won’t close or reload tabs for you.',
  keepWorking: 'Keep working',
  recovery: {
    eyebrow: 'LOCAL DESIGN RECOVERY',
    corruptTitle: 'Recovery cannot be opened',
    restoreTitle: 'Recover your unsaved design',
    corruptDetail: 'The recovery record is invalid, from a newer format, or too large. Restore is unavailable. Its stored bytes are preserved unless you explicitly discard it.',
    restoreDetail: 'A recoverable design was found on this browser. Choose whether to restore it or discard this local recovery before editing.',
    design: 'Design', revision: 'Revision', symbols: 'Symbols',
    note: 'Recovery is not a confirmed saved file. Restoring recovers only the applied design, not undo history, a file association or a running simulation.',
    busy: 'Restoring recovery…', restore: 'Restore recovery', discard: 'Discard recovery',
    choiceNote: 'Nothing is restored or discarded until you choose. Escape and clicking outside keep this decision open.',
  },
  notices: {
    initial: 'Never confirmed saved. Only APPLIED form changes are saved.',
    unavailable: (detail: string) => `Recovery unavailable: ${detail}`,
    unavailableEditing: (detail: string) => `Recovery unavailable: ${detail}. Editing and Download copy remain available.`,
    foreign: 'Another tab changed recovery. This tab will not write/clear recovery; use explicit Save or Download copy.',
    foreignLocked: 'Another tab changed recovery. This tab will not change that record. Reload to review the latest recovery before choosing.',
    foreignReload: 'Another tab changed recovery. Reload to review the latest recovery before choosing.',
    failed: (detail: string) => `File action canceled or failed: ${detail}. Current design preserved unless a replacement was explicitly completed.`,
    downloaded: 'Download copy requested — NOT confirmed saved. Dirty/recovery retained. Only applied form changes included.',
    saved: (name: string) => `Last successful native save: ${name}. Only APPLIED form changes included.`,
    canceled: 'Switch canceled; drawing and history preserved.',
    restored: 'Recovered design — unconfirmed. Undo history and file association were not recovered.',
    opened: 'Design opened — unconfirmed. No overwrite handle associated. Only applied changes are saved.',
    openedAssociated: (name: string) => `Opened ${name} — only applied design included; native handle associated.`,
    restoreFailed: (detail: string) => `Recovery restore failed: ${detail}. The recovery record is preserved; try again or explicitly discard it.`,
    discarded: 'Recovery discarded. Blank design remains unconfirmed.',
    discardFailed: (detail: string) => `Recovery discard failed: ${detail}. The recovery record is preserved; try again.`,
  },
  cleanupFailed: (detail: string) => `Recovery cleanup unavailable: ${detail}`,
  oldRecoveryFailed: (detail: string) => `Old recovery could not be removed: ${detail}`,
};

export const fileCopy: Record<EditorLanguage, typeof english> = {
  en: english,
  es: {
    guardWords: { save: 'Guardar', discard: 'Descartar', cancel: 'Cancelar' },
    guardPrompt: (save, discard, cancel) => `Hay trabajo sin guardar o sin guardado confirmado. Escribe ${save}, ${discard} o ${cancel}. Solo se guardan los cambios APLICADOS.`,
    files: 'Archivos y recuperación',
    designFiles: 'Archivos de diseño',
    authoringLocked: '— Operación en curso: edición bloqueada',
    newDesign: 'Nuevo',
    open: 'Abrir',
    openCircuit: 'Abrir archivo de circuito',
    save: 'Guardar',
    download: 'Descargar copia',
    moreFiles: 'Más archivos',
    example: 'Cargar ejemplo',
    pushbuttonExample: 'Cargar comparación de pulsadores',
    interlockExample: 'Cargar lección de enclavamiento de relés',
    timedExample: 'Cargar lección de conmutación temporizada',
    exportSvg: 'Exportar diseño SVG',
    printPreview: 'Vista previa de impresión del diseño',
    print: 'Imprimir diseño',
    busy: 'Operación de archivo en curso',
    unsaved: 'Cambios sin guardar',
    confirmed: 'Guardado confirmado',
    notConfirmed: 'Guardado sin confirmar',
    attention: 'Revisa el estado del archivo',
    fileHelp: 'Solo se guardan los cambios APLICADOS. Descargar no confirma el guardado. La exportación y la impresión recortan al tamaño de la página; los datos fuera de ella se conservan en el proyecto. Escala física no certificada. No se envían datos de usuario.',
    offlineReady: 'Listo sin conexión — recursos guardados; las actualizaciones se activan al cerrar todas las pestañas',
    offlinePending: 'Los recursos para trabajar sin conexión aún no están listos',
    offlineUnavailable: 'Recursos para trabajar sin conexión no disponibles',
    checkingUpdate: 'Buscando una actualización del editor…',
    updateUnavailable: 'No se pudo buscar una actualización del editor. Puedes seguir trabajando y volver a intentarlo con conexión.',
    noUpdate: 'Aún no hay una actualización del editor lista para abrir',
    checkUpdate: 'Buscar actualizaciones del editor',
    sourceRevision: 'Revisión del código en esta pestaña:',
    newTab: 'se abre en una pestaña nueva',
    fullRevision: 'Revisión completa del código',
    sourceUnavailable: 'Revisión del código en esta pestaña: no disponible.',
    updateReady: 'Actualización del editor lista',
    updateHow: 'Cómo actualizar de forma segura',
    updateGuidance: 'Instrucciones para actualizar el editor',
    updateInstructions: 'Guarda el diseño o descarga y vuelve a abrir la copia para verificarla. Revisa si quieres conservar trabajo de otras pestañas o ventanas abiertas del editor. Cierra todas las pestañas y ventanas de este editor, incluida esta, y luego ábrelo con conexión en tu ventana habitual. El editor no cerrará ni recargará las pestañas por ti.',
    keepWorking: 'Seguir trabajando',
    recovery: {
      eyebrow: 'RECUPERACIÓN LOCAL DEL DISEÑO',
      corruptTitle: 'No se puede abrir la recuperación',
      restoreTitle: 'Recupera tu diseño sin guardar',
      corruptDetail: 'El registro de recuperación no es válido, usa un formato más reciente o es demasiado grande. No se puede restaurar. Los datos se conservan a menos que los descartes explícitamente.',
      restoreDetail: 'Se encontró un diseño recuperable en este navegador. Antes de editar, elige si quieres restaurarlo o descartar esta recuperación local.',
      design: 'Diseño', revision: 'Revisión', symbols: 'Símbolos',
      note: 'La recuperación no es un archivo con guardado confirmado. Solo restaura el diseño aplicado; no restaura el historial, la asociación de archivo ni una simulación en curso.',
      busy: 'Restaurando recuperación…', restore: 'Restaurar recuperación', discard: 'Descartar recuperación',
      choiceNote: 'No se restaura ni se descarta nada hasta que elijas. La tecla Escape y los clics fuera de la ventana mantienen abierta esta decisión.',
    },
    notices: {
      initial: 'No hay guardado confirmado. Solo se guardan los cambios APLICADOS.',
      unavailable: detail => `Recuperación no disponible: ${detail}`,
      unavailableEditing: detail => `Recuperación no disponible: ${detail}. Puedes seguir editando o descargar una copia.`,
      foreign: 'Otra pestaña cambió la recuperación. Esta pestaña no la escribirá ni la borrará; usa Guardar o Descargar copia.',
      foreignLocked: 'Otra pestaña cambió la recuperación. Esta pestaña no modificará ese registro. Recarga para revisar la recuperación más reciente antes de elegir.',
      foreignReload: 'Otra pestaña cambió la recuperación. Recarga para revisar la recuperación más reciente antes de elegir.',
      failed: detail => `La operación de archivo se canceló o falló: ${detail}. El diseño actual se conserva salvo que se haya completado explícitamente su sustitución.`,
      downloaded: 'Descarga de copia solicitada — guardado NO confirmado. Se conservan los cambios sin guardar y la recuperación. La copia solo incluye los cambios aplicados.',
      saved: name => `Último guardado correcto en archivo: ${name}. Solo incluye los cambios APLICADOS.`,
      canceled: 'Sustitución cancelada; se conservan el dibujo y el historial.',
      restored: 'Diseño recuperado sin confirmar el guardado. No se recuperaron el historial ni la asociación de archivo.',
      opened: 'Diseño abierto sin confirmar el guardado. No está asociado a un archivo para sobrescribir. Solo se guardan los cambios aplicados.',
      openedAssociated: name => `Se abrió ${name} con los cambios aplicados; el archivo queda asociado.`,
      restoreFailed: detail => `Falló la restauración: ${detail}. Se conserva el registro de recuperación; vuelve a intentarlo o descártalo explícitamente.`,
      discarded: 'Recuperación descartada. El diseño en blanco sigue sin guardado confirmado.',
      discardFailed: detail => `No se pudo descartar la recuperación: ${detail}. Se conserva el registro; vuelve a intentarlo.`,
    },
    cleanupFailed: detail => `No se pudo limpiar la recuperación: ${detail}`,
    oldRecoveryFailed: detail => `No se pudo eliminar la recuperación anterior: ${detail}`,
  },
};

export function replacementPrompt(language: EditorLanguage) {
  const { guardPrompt, guardWords } = fileCopy[language];
  return { message: guardPrompt(guardWords.save, guardWords.discard, guardWords.cancel), defaultValue: guardWords.cancel };
}

export function readReplacementChoice(language: EditorLanguage, input: string | null): 'save' | 'discard' | 'cancel' {
  const { save, discard } = fileCopy[language].guardWords;
  const choice = input?.toLowerCase();
  if (choice === save.toLowerCase()) return 'save';
  if (choice === discard.toLowerCase()) return 'discard';
  return 'cancel';
}

type Notices = typeof english.notices;
type DetailedNotice = { [K in keyof Notices]: Notices[K] extends string ? never : K }[keyof Notices];
export type FileNotice = (
  | { kind: Exclude<keyof Notices, DetailedNotice>; detail?: never }
  | { kind: DetailedNotice; detail: string }
) & { warning?: { kind: 'cleanupFailed' | 'oldRecoveryFailed' | 'unavailable'; detail: string } | undefined };

export function fileNoticeText(language: EditorLanguage, notice: FileNotice) {
  const copy = fileCopy[language];
  const content = copy.notices[notice.kind];
  const base = typeof content === 'string' ? content : content(notice.detail ?? '');
  const warning = notice.warning;
  if (!warning) return base;
  const renderWarning = warning.kind === 'unavailable' ? copy.notices.unavailable : copy[warning.kind];
  return `${base} ${renderWarning(warning.detail)}`;
}

export function fileNoticeNeedsAttention(notice: FileNotice): boolean {
  return !!notice.warning || ['unavailable', 'unavailableEditing', 'foreign', 'failed', 'restoreFailed', 'discardFailed'].includes(notice.kind);
}
