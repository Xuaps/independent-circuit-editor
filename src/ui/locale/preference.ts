export type EditorLanguage = 'en' | 'es';

export const editorLanguageKey = 'independent-circuit:language:v1';
type LanguageStorage = Pick<Storage, 'getItem' | 'setItem'>;
const browserStorage = (): LanguageStorage => window.localStorage;

export function isEditorLanguage(value: unknown): value is EditorLanguage {
  return value === 'en' || value === 'es';
}

// Accessing localStorage itself can throw, not just reading or writing a key.
export function readEditorLanguage(storage = browserStorage): EditorLanguage {
  try {
    const value = storage().getItem(editorLanguageKey);
    return isEditorLanguage(value) ? value : 'en';
  } catch {
    return 'en';
  }
}

export function storeEditorLanguage(language: EditorLanguage, storage = browserStorage): boolean {
  try {
    storage().setItem(editorLanguageKey, language);
    return true;
  } catch {
    return false;
  }
}
