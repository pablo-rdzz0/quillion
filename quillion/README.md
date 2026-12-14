# Quillion

A multiplayer party game that mixes Krillion with Preguntados. Each round has a category and a prompt, and every player has 20 seconds to give the **rarest correct answer** they can think of.

## Run it

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
npm install
npm start
```

The terminal prints two addresses:

- `http://localhost:3000` opens the game on your computer.
- `http://192.168.x.x:3000` lets phones on the **same Wi-Fi** join.

One person creates a room. Everyone else enters the 4-letter code or opens the invite link.

## Rules (as built)

| Tier | Points | Reaction |
|---|---|---|
| Too Easy | 10 | "Really?" |
| Mid | 30 | "Okay, I guess" |
| Good Find | 60 | |
| Wonderful Shout | 85 | |
| Genius | 100 | |

- 2–8 players. The host picks 10, 15 or 20 rounds.
- Round 1 uses a random category.
- Answers stay hidden until the timer runs out or everyone has locked in.
- **Answer not on the list?** It isn't locked in. You're told right away and can try again until the timer runs out. No valid answer by then scores **0**. Failed tries show up in the reveal.
- **Same answer as someone else?** Both players score, but each slower duplicate gets **−20%**.
- The **best answer** of the round picks the next category. If two answers tie, the faster one wins.
- **Category lock:** once you pick a category, you can't pick it again until you've picked every other one. "Random" is always available.
- If nobody scores, or the picker runs out of time (15 s), the next category is random.
- After each round, the reveal shows a few Genius answers that nobody said.
- If someone refreshes or loses connection, they rejoin with the same seat and score.

## Files

| File | What it does |
|---|---|
| `questions.json` | All categories, prompts and answer lists. **This is the file you'll edit most.** |
| `matcher.js` | Matches what a player typed to an answer (ignores accents, caps, punctuation; forgives small typos) |
| `game.js` | All game rules: rounds, scoring, duplicates, category lock |
| `server.js` | Web server and real-time connection (Socket.IO) |
| `public/` | What runs on each phone (`app.js`, `style.css`) |
| `test/simulate.js` | Plays a full game with 3 bots and checks every rule |
| `check-questions.js` | Checks `questions.json` for duplicate or colliding answers |

Timing values (20 s answers, 15 s picks, and so on) are at the top of `game.js`.

## Adding questions

```json
{
  "id": "geo-south-america",
  "category": "geography",
  "prompt": "Name a country in South America",
  "ignoreWords": [],
  "answers": {
    "easy": ["Brazil", "Argentina"],
    "mid": ["Chile", "Peru"],
    "good": ["Ecuador"],
    "wonderful": ["Guyana"],
    "genius": ["Suriname"]
  }
}
```

- `"Ivory Coast|Côte d'Ivoire"` shows the first name, and the names after `|` also count.
- `ignoreWords` are words dropped before matching. For example, with `"cheese"`, "cheddar cheese" matches "Cheddar".
- Run `npm run check` after editing, and `npm test` to play a simulated game.

## Putting it online

To play with people who aren't on your Wi-Fi, deploy the folder to any Node host that supports WebSockets, such as Render, Railway or Fly.io. Use `npm install` as the build command and `npm start` as the start command. The server reads the `PORT` environment variable automatically.

## Ideas for next versions

- **AI judge.** A local LLM (for example, through Ollama) rates answers that aren't on the list, so valid but missing answers can still score.
- **Real rarity.** Save every answer from every game, and let tiers shift based on how often players actually give each one.
- More questions per category, plus Spanish prompts.
- Sound effects and a "shared screen" mode for a TV.
