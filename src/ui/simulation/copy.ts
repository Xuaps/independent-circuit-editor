import type { EditorLanguage } from '../locale/preference';

const english = {
  modes: { Editing: 'Editing', Running: 'Running', Paused: 'Paused', Faulted: 'Faulted' },
  editChip: 'EDIT',
  controls: 'Runtime controls',
  run: 'Run', pause: 'Pause', resume: 'Resume', step: 'Step +1 ms', stop: 'Stop simulation',
  runtime: 'Runtime', reset: 'Reset runtime', simulation: 'Simulation',
  virtualTime: 'Virtual time', fault: '',
  readiness: 'Design readiness',
  sourceMissing: 'No DC source is placed. Use Stop simulation to unlock editing, then choose DC source in Build and place one.',
  bindingHint: '',
  momentary: 'Momentary controls',
  hold: (name: string, normallyClosed: boolean) => `Hold ${name} (${normallyClosed ? 'NC' : 'NO'})`,
  operate: (name: string) => `Operate ${name}`,
  technical: 'Live values and electrical details',
  diagnosticAction: 'Stop, select implicated objects and repair design.',
};

export const simulationCopy: Record<EditorLanguage, typeof english> = {
  en: english,
  es: {
    modes: { Editing: 'Edición', Running: 'En marcha', Paused: 'En pausa', Faulted: 'Con fallo' },
    editChip: 'EDICIÓN',
    controls: 'Controles de simulación',
    run: 'Simular', pause: 'Pausar', resume: 'Reanudar', step: 'Avanzar 1 ms', stop: 'Detener simulación',
    runtime: 'Simulación', reset: 'Reiniciar simulación', simulation: 'Simulación',
    virtualTime: 'Tiempo virtual', fault: 'Fallo de simulación. Detén la simulación antes de corregir el diseño.',
    readiness: 'Preparación del diseño',
    sourceMissing: 'No hay una fuente de CC en el diseño. Detén la simulación para desbloquear la edición y coloca una fuente de CC desde Construir.',
    bindingHint: 'Hay símbolos sin vincular o con vínculos incorrectos. Detén la simulación, selecciona el símbolo y revisa sus vínculos en el inspector.',
    momentary: 'Controles momentáneos',
    hold: (name, normallyClosed) => `Mantener pulsado ${name} (${normallyClosed ? 'NC' : 'NA'})`,
    operate: name => `Accionar ${name}`,
    technical: 'Valores en vivo y detalles eléctricos (en inglés)',
    diagnosticAction: 'Detén la simulación, selecciona los objetos indicados y corrige el diseño.',
  },
};
