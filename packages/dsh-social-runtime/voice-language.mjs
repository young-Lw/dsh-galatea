// The existing dialogue model writes the line in context. These checks select a
// pronunciation mode for text that already exists. They do not translate a line.
const supported = new Set(['zh', 'ja', 'en']);
export const isVoiceLanguage = value => supported.has(value);

function scriptEvidence(value) {
  const text = String(value ?? '').slice(0, 4096).trim();
  // Titles and examples in other languages should not outweigh the surrounding
  // sentence. When the whole line is a quotation, it is the material to read.
  const outer = text.replace(/“[^”]*”|「[^」]*」|『[^』]*』|《[^》]*》|"[^"]*"|`[^`]*`/g, ' ');
  const line = /\p{L}/u.test(outer) ? outer : text;
  const kana = (line.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length;
  const han = (line.match(/\p{Script=Han}/gu) ?? []).length;
  const words = line.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g) ?? [];
  if (/^[A-Za-z][A-Za-z0-9_-]*\d[A-Za-z0-9_-]*[.!?]?$/u.test(line.trim())) return '';
  if (kana && (!han || kana * 3 >= han)) return 'ja';
  if (han && (words.length < 3 || words.length < han)) return 'han';
  // A single ordinary word is still English. An acronym or mixed identifier
  // (OK, FGO, Live2D) can occur in any of the three languages.
  if (words.length >= 2 || (/^[^\p{L}\d]*[A-Za-z][a-z]+[^\p{L}\d]*$/u.test(line) && words.length)) return 'en';
  return '';
}

export function resolveVoiceLanguage(text, {languageHint, recentTexts = []} = {}) {
  const observed = scriptEvidence(text);
  if (observed === 'ja' || observed === 'en') return observed;
  // A whole utterance in kanji can be Japanese. A model hint for English
  // cannot make Chinese characters English. A long Chinese line after a
  // Japanese exchange should switch back even when no model hint was given.
  if (observed === 'han' && (String(text).match(/\p{Script=Han}/gu) ?? []).length > 4) return 'zh';
  if (observed === 'han' && isVoiceLanguage(languageHint)) return languageHint === 'ja' ? 'ja' : 'zh';
  if (!observed && isVoiceLanguage(languageHint)) return languageHint;
  for (const recent of recentTexts.slice(-3).reverse()) {
    const previous = scriptEvidence(recent);
    if (previous) return previous === 'ja' || (!observed && previous === 'en') ? previous : 'zh';
  }
  return 'zh';
}
