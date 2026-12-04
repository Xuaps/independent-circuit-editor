import {
  maintainedSwitchId, selectorContactId, selectorControllerId, timedContactId, timedNcContactId, timerCoilId, type DefinitionId,
} from '../../core/catalog';
import type { EditorLanguage } from './preference';

export const partTitles = {
  en: {
    'core.dc.supply': 'DC source',
    'core.pushbutton.no': 'NO pushbutton',
    'core.pushbutton.nc': 'NC pushbutton (Stop)',
    'core.relay.coil': 'Relay coil',
    'core.relay.contact.no': 'Relay NO contact',
    'core.relay.contact.nc': 'Relay NC contact',
    'core.lamp': 'Lamp',
    [maintainedSwitchId]: 'Maintained ON/OFF switch (SPST)',
    [selectorControllerId]: 'A/B selector (controller)',
    [selectorContactId]: 'Linked selector contact (2 terminals)',
    [timerCoilId]: 'On-delay timer coil (fixed 1 virtual second)',
    [timedContactId]: 'Timed NO contact (link to timer)',
    [timedNcContactId]: 'Timed NC contact (link to timer)',
  },
  es: {
    'core.dc.supply': 'Fuente de CC',
    'core.pushbutton.no': 'Pulsador NA',
    'core.pushbutton.nc': 'Pulsador NC (Paro)',
    'core.relay.coil': 'Bobina de relé',
    'core.relay.contact.no': 'Contacto NA de relé',
    'core.relay.contact.nc': 'Contacto NC de relé',
    'core.lamp': 'Lámpara',
    [maintainedSwitchId]: 'Interruptor mantenido (SPST)',
    [selectorControllerId]: 'Selector A/B (controlador)',
    [selectorContactId]: 'Contacto vinculado al selector (2 terminales)',
    [timerCoilId]: 'Bobina de temporizador a la conexión (1 segundo virtual fijo)',
    [timedContactId]: 'Contacto temporizado NA (vincular al temporizador)',
    [timedNcContactId]: 'Contacto temporizado NC (vincular al temporizador)',
  },
} satisfies Record<EditorLanguage, Record<DefinitionId, string>>;

function normalizeLabel(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}+/gu, '').replace(/[-/\s]+/g, ' ').trim();
}

/** Search display names independently of identity; English names stay usable in Español. */
export function partMatches(id: DefinitionId, search: string, language: EditorLanguage) {
  const query = search.trim().toLowerCase();
  if (!query) return false;
  const labelQuery = normalizeLabel(query);
  return `${partTitles.en[id]} ${id}`.toLowerCase().includes(query)
    || (labelQuery !== '' && (normalizeLabel(partTitles.en[id]).includes(labelQuery)
      || normalizeLabel(partTitles[language][id]).includes(labelQuery)));
}
