// Turns what a player typed into one of the question's known answers.
//
// Answers in questions.json look like "Ivory Coast|Côte d'Ivoire" — the first
// name is what gets shown, the rest are aliases that also count.

const TIER_ORDER = ['easy', 'mid', 'good', 'wonderful', 'genius'];

// "Côte d'Ivoire!" -> "cote divoire"  (lowercase, no accents, no punctuation)
function normalize(text, ignoreWords = []) {
  let s = String(text)
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // strip accents
    .toLowerCase()
    .replace(/['’`]/g, '')        // "bug's" -> "bugs"
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')  // everything else becomes a space
    .trim();
  const ignore = new Set(ignoreWords.map(w => w.toLowerCase()));
  const words = s.split(' ').filter(Boolean);
  const kept = words.filter(w => !ignore.has(w) && !['the', 'a', 'an'].includes(w));
  if (kept.length) return kept.join(' ');
  // Nothing left (e.g. "Vitamin A")? Then "a" is the answer, not an article.
  const fallback = words.filter(w => !ignore.has(w));
  return (fallback.length ? fallback : words).join(' ');
}

// The comparison key ignores spaces too, so "Monsters Inc" == "monstersinc".
function keyOf(text, ignoreWords) {
  return normalize(text, ignoreWords).replace(/ /g, '');
}

function levenshtein(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

// How many typos we forgive. Deliberately strict: short words get none,
// so "Mali" can't turn into "Bali" and gibberish doesn't score.
function allowedTypos(len) {
  if (len >= 9) return 2;
  if (len >= 5) return 1;
  return 0;
}

// Build a lookup table for one question (done once at startup).
function buildIndex(question) {
  const ignore = question.ignoreWords || [];
  const entries = [];      // [{ display, tier, keys }]
  const byKey = new Map(); // key -> entry index
  const problems = [];
  for (const tier of TIER_ORDER) {
    for (const raw of question.answers[tier] || []) {
      const names = raw.split('|').map(s => s.trim()).filter(Boolean);
      const idx = entries.length;
      const keys = [];
      for (const name of names) {
        const k = keyOf(name, ignore);
        if (!k) { problems.push(`empty key for "${name}"`); continue; }
        if (byKey.has(k) && byKey.get(k) !== idx) {
          problems.push(`"${name}" collides with "${entries[byKey.get(k)].display}"`);
          continue;
        }
        byKey.set(k, idx);
        keys.push(k);
      }
      entries.push({ display: names[0], tier, keys });
    }
  }
  return { entries, byKey, ignore, problems };
}

// Returns the matching entry index, or -1 if the answer isn't on the list.
function matchAnswer(index, text) {
  const k = keyOf(text, index.ignore);
  if (!k) return -1;
  if (index.byKey.has(k)) return index.byKey.get(k);

  const maxTypos = allowedTypos(k.length);
  if (maxTypos === 0) return -1;
  const tierRank = i => TIER_ORDER.indexOf(index.entries[i].tier);
  let best = -1, bestDist = Infinity;
  for (const [candidate, idx] of index.byKey) {
    if (allowedTypos(candidate.length) === 0) continue; // never fuzz onto short answers
    const d = levenshtein(k, candidate);
    if (d > maxTypos) continue;
    // Closest wins. If two answers are equally close ("Nigera" -> Nigeria or Niger?),
    // take the LOWER-scoring one, so a typo can never be worth more than a real answer.
    if (d < bestDist || (d === bestDist && tierRank(idx) < tierRank(best))) { best = idx; bestDist = d; }
  }
  return best;
}

module.exports = { normalize, keyOf, buildIndex, matchAnswer, TIER_ORDER };
