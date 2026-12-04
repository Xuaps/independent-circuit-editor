import { describe, expect, it } from 'vitest';
import { definitionsFor, timedNcContactId } from '../../src/core/catalog';
import { editorLanguageKey, readEditorLanguage, storeEditorLanguage } from '../../src/ui/locale/preference';
import { partMatches, partTitles } from '../../src/ui/locale/parts';
import { fileNoticeNeedsAttention, fileNoticeText, fileCopy, readReplacementChoice, replacementPrompt } from '../../src/ui/files/copy';
import { CorruptRecoveryError, RecoveryStore } from '../../src/hosts/browser/recovery';

describe('browser editor language preference', () => {
  function memory() {
    const values = new Map<string, string>([['independent-circuit:recovery:v1', 'untouched recovery bytes']]);
    return { values, storage: () => ({
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    }) };
  }

  it('uses only explicit supported preferences and never alters the recovery key', () => {
    const { values, storage } = memory();
    expect(readEditorLanguage(storage)).toBe('en');
    for (const invalid of ['ES', 'es-MX', '', 'fr']) {
      values.set(editorLanguageKey, invalid);
      expect(readEditorLanguage(storage)).toBe('en');
    }
    expect(storeEditorLanguage('es', storage)).toBe(true);
    expect(readEditorLanguage(storage)).toBe('es');
    expect(storeEditorLanguage('en', storage)).toBe(true);
    expect(readEditorLanguage(storage)).toBe('en');
    expect(values.get('independent-circuit:recovery:v1')).toBe('untouched recovery bytes');
  });

  it('falls back to English on blocked reads and distinguishes a failed write from persistence', () => {
    const inaccessible = () => { throw new Error('Storage unavailable'); };
    expect(readEditorLanguage(inaccessible)).toBe('en');
    expect(storeEditorLanguage('es', inaccessible)).toBe(false);
    const { storage } = memory();
    expect(storeEditorLanguage('es', () => ({ ...storage(), setItem() { throw new Error('Quota'); } }))).toBe(false);
    expect(readEditorLanguage(storage)).toBe('en');
  });
});

describe('localized file safety', () => {
  it.each(['en', 'es'] as const)('uses the displayed %s guard words and defaults to Cancel on any unknown input', language => {
    const { save, discard, cancel } = fileCopy[language].guardWords;
    const prompt = replacementPrompt(language);
    for (const word of [save, discard, cancel]) expect(prompt.message).toContain(word);
    expect(prompt.defaultValue).toBe(cancel);
    expect(readReplacementChoice(language, save.toUpperCase())).toBe('save');
    expect(readReplacementChoice(language, discard.toLowerCase())).toBe('discard');
    for (const input of [cancel, null, '', '???', ` ${discard}`, fileCopy[language === 'en' ? 'es' : 'en'].guardWords.discard]) {
      expect(readReplacementChoice(language, input)).toBe('cancel');
    }
  });

  it('uses the file outcome and recovery warning, not rendered words, for status attention', () => {
    const failed = { kind: 'failed', detail: 'write denied' } as const;
    expect(fileNoticeNeedsAttention(failed)).toBe(true);
    expect(fileNoticeText('es', failed)).toContain('se canceló o falló: write denied');
    expect(fileNoticeNeedsAttention({ kind: 'saved', detail: 'Another tab unavailable failed' })).toBe(false);
    const download = { kind: 'downloaded', warning: { kind: 'unavailable', detail: 'quota' } } as const;
    expect(fileNoticeNeedsAttention(download)).toBe(true);
    expect(fileNoticeText('es', download)).toContain('guardado NO confirmado');
    expect(fileNoticeText('es', download)).toContain('Recuperación no disponible: quota');
  });

  it('distinguishes corrupt bytes from a storage failure without reading the error wording', () => {
    const writes = { setItem() { throw Error('Must not write'); }, removeItem() { throw Error('Must not clear'); } };
    expect(() => new RecoveryStore({ ...writes, getItem: () => '{corrupt' }).read()).toThrow(CorruptRecoveryError);
    const denied = new Error('Recovery is corrupt'); // A storage error is not a corrupt record, even if its wording matches.
    expect(() => new RecoveryStore({ ...writes, getItem: () => { throw denied; } }).read()).toThrow(denied);
    expect(denied).not.toBeInstanceOf(CorruptRecoveryError);
  });
});

describe('editor part names and search', () => {
  it('matches Spanish with accent, case and spacing variations without losing English or IDs', () => {
    expect(partMatches('core.relay.coil', '  BOBINA   DE RELE ', 'es')).toBe(true);
    expect(partMatches('core.lamp', 'lampara', 'es')).toBe(true);
    expect(partMatches('core.relay.coil', 'relay coil', 'es')).toBe(true);
    expect(partMatches('core.relay.coil', 'CORE.RELAY.COIL', 'es')).toBe(true);
    expect(partMatches('core.relay.coil', 'bobina de relé', 'en')).toBe(false);
    expect(partMatches('core.lamp', '  / - ', 'es')).toBe(false);
  });

  it('keeps installed profiles authoritative even when a newer part name matches', () => {
    const query = 'contacto temporizado nc';
    expect(partMatches(timedNcContactId, query, 'es')).toBe(true);
    expect(definitionsFor(4).filter(d => partMatches(d.id, query, 'es'))).toEqual([]);
    expect(definitionsFor(5).filter(d => partMatches(d.id, query, 'es')).map(d => d.id)).toEqual([timedNcContactId]);
    expect(definitionsFor(5).every(d => partTitles.en[d.id] && partTitles.es[d.id])).toBe(true);
  });
});
