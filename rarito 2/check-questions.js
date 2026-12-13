// Run with: npm run check
// Catches typos in questions.json: duplicate answers, aliases that collide, etc.
const bank = require('./questions.json');
const { buildIndex, TIER_ORDER } = require('./matcher');

let errors = 0;
const catIds = new Set(bank.categories.map(c => c.id));
const qIds = new Set();
const perCat = {};

for (const q of bank.questions) {
  if (qIds.has(q.id)) { console.log(`✗ duplicate question id ${q.id}`); errors++; }
  qIds.add(q.id);
  if (!catIds.has(q.category)) { console.log(`✗ ${q.id}: unknown category ${q.category}`); errors++; }
  for (const t of Object.keys(q.answers)) {
    if (!TIER_ORDER.includes(t)) { console.log(`✗ ${q.id}: unknown tier "${t}"`); errors++; }
  }
  const idx = buildIndex(q);
  for (const p of idx.problems) { console.log(`✗ ${q.id}: ${p}`); errors++; }
  perCat[q.category] = (perCat[q.category] || 0) + 1;
  const counts = TIER_ORDER.map(t => (q.answers[t] || []).length);
  console.log(`  ${q.id.padEnd(22)} ${String(idx.entries.length).padStart(3)} answers  [${counts.join(' / ')}]`);
}

console.log('\nQuestions per category:', perCat);
console.log(errors ? `\n${errors} problem(s) found` : '\nAll good ✓');
process.exit(errors ? 1 : 0);
