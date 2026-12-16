// Kana -> Hepburn-style romaji, so "うっせぇわ" can match "Usseewa".
// Kanji cannot be romanised without a dictionary: text with kanji is left alone.

const BASE = {
  あ: "a", い: "i", う: "u", え: "e", お: "o",
  か: "ka", き: "ki", く: "ku", け: "ke", こ: "ko", が: "ga", ぎ: "gi", ぐ: "gu", げ: "ge", ご: "go",
  さ: "sa", し: "shi", す: "su", せ: "se", そ: "so", ざ: "za", じ: "ji", ず: "zu", ぜ: "ze", ぞ: "zo",
  た: "ta", ち: "chi", つ: "tsu", て: "te", と: "to", だ: "da", ぢ: "ji", づ: "zu", で: "de", ど: "do",
  な: "na", に: "ni", ぬ: "nu", ね: "ne", の: "no",
  は: "ha", ひ: "hi", ふ: "fu", へ: "he", ほ: "ho", ば: "ba", び: "bi", ぶ: "bu", べ: "be", ぼ: "bo",
  ぱ: "pa", ぴ: "pi", ぷ: "pu", ぺ: "pe", ぽ: "po",
  ま: "ma", み: "mi", む: "mu", め: "me", も: "mo",
  や: "ya", ゆ: "yu", よ: "yo",
  ら: "ra", り: "ri", る: "ru", れ: "re", ろ: "ro",
  わ: "wa", ゐ: "i", ゑ: "e", を: "o", ん: "n", ゔ: "vu",
  ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o", ゎ: "wa",
};
const YOUON = { ゃ: "ya", ゅ: "yu", ょ: "yo" };

export const hasKana = (s) => /[ぁ-ゖァ-ヺ]/.test(s);
export const hasKanji = (s) => /[一-鿿㐀-䶿]/.test(s);

const toHiragana = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

export function toRomaji(input) {
  const s = toHiragana((input || "").normalize("NFKC"));
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const next = s[i + 1];
    if (c === "っ" || c === "ッ") {
      // small tsu doubles the next consonant
      const r = BASE[next] || "";
      if (r && !/^[aeiou]/.test(r)) out += r[0] === "c" ? "t" : r[0];
      continue;
    }
    if (c === "ー") {
      const m = out.match(/[aeiou]$/);
      if (m) out += m[0];
      continue;
    }
    let r = BASE[c];
    if (r === undefined) {
      out += c;
      continue;
    }
    if (YOUON[next] && /i$/.test(r)) {
      // き + ゃ -> kya, し + ゃ -> sha, ち + ゃ -> cha, じ + ゃ -> ja
      const y = YOUON[next];
      r = /^(sh|ch|j)i$/.test(r) ? r.slice(0, -1) + y.slice(1) : r.slice(0, -1) + y;
      i++;
    }
    out += r;
  }
  return out;
}

/** Romaji version of a string if it is written in kana without kanji, else null. */
export function romajiVariant(s) {
  if (!s || !hasKana(s) || hasKanji(s)) return null;
  const r = toRomaji(s);
  return r !== s ? r : null;
}
