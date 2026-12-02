# LAST SHOT

**Think differently. Draw wisely. Trust nobody.**

LAST SHOT is a real-time browser party game for two to six players. Every cowboy starts with 100 HP. Answer a prompt to earn Power Points, then spend the round's power on a shot, a tonic, or cover. The last cowboy standing wins. If the remaining cowboys fall in the same round, the match is a draw.

## Launch locally

Install Node.js 22 or newer, then run these commands from the project folder.

```sh
npm install
npm start
```

Open `http://localhost:3000`. Pick a cowboy, choose **Play**, enter a username, and select **Create Room**. Share the lobby's room code. Other players choose **Play**, enter a username and the code, then select **Join**. The host selects **Ready Up** and can start once at least two participants are connected.

### Play on the same network

1. Start the server on one computer and keep the terminal open.
2. Find the `LAN` URL for the active Wi-Fi or Ethernet adapter in the server's terminal output. On Windows, use `ipconfig` to identify the adapter's local IPv4 address if the terminal lists several.
3. Share the LAN URL and room code with friends on the same network. For example, a host at `192.168.1.23` shares `http://192.168.1.23:3000`.
4. If another device cannot reach the page, confirm both devices are on the same network and allow incoming connections on port 3000 through the host firewall for that private network.

### Practice with bots

```sh
npm install
npm run dev
```

Create a room, use **Add Practice Bot** to fill one or more seats, ready up, and start. Bots enter answers from the bank and choose actions within the same server rules as human players. This lobby control is available in development mode.

The server binds to `0.0.0.0:3000` by default. Set `HOST` or `PORT` to change those values. Set `SPECIAL_ROUNDS=0` to disable all special events. Use `npm run dev` or set `DEV_MODE=1` to enable bots. The following PowerShell example starts practice mode on port 3001 with standard rounds.

```powershell
$env:PORT = '3001'
$env:SPECIAL_ROUNDS = '0'
npm run dev
```

## Play a round

The match and each new round begin with a three-second countdown. The question appears in the middle of the arena, then moves into the header before the answer timer starts.

1. **Answer.** Read the shared prompt and lock one accepted answer within 20 seconds. If the game rejects an answer, try another before the same timer expires. Other players see your submission status once you lock a valid answer.
2. **Reveal.** The answer leaderboard reveals one cowboy every two seconds, starting with the lowest-scoring answers at the bottom and building toward the highest-scoring at the top. Answers earn Posse Pick for a shared pick, Lone Rider for a solo pick, or Legendary Draw for the rarest solo pick. A player who runs out of time without a valid answer gets No Draw. The completed board stays up for three seconds. Blind Draw ranks by uniqueness and hides Power Points until combat is resolved.
3. **Decide.** After the three-second **Make your move** cue, you have 15 seconds to lock one action. For a shot, select a surviving opponent in the arena. Moves stay private until everyone has locked in or the timer expires.
4. **Watch the standoff.** The cowboys shoot, drink, or take cover one at a time. Damage and healing appear as each move lands. A cowboy who takes cover against an incoming shot uses their turn immediately. Locked moves still count toward the simultaneous round result, and eliminations are confirmed once all moves have played.
5. **Review.** Check the round summary and prepare for the next prompt. Damage, healing, and block numbers remain visible in the arena through the summary. Power and cover expire at the end of every round. Eliminated cowboys can spectate.

| Action | Effect |
| --- | --- |
| Shoot | Deal damage equal to 100% of your power to one other surviving cowboy. |
| Drink | Restore 75% of your power, rounded down, up to 100 HP. |
| Take Cover | Absorb damage up to 150% of your power, rounded down. |

The normal timeout action is Take Cover. During No Man’s Land it is Drink. A full timed round takes about 59–73 seconds under standard rules, depending on how many cowboys are playing. The answer and decision phases can advance early when everyone locks in.

After the match, the scoreboard shows rankings, damage dealt, damage blocked, health restored, and unique valid answers. Rankings share a place when cowboys fall in the same round. Select **Play Again** to vote for a rematch, **Return to Lobby** to regroup in the same room, or **Main Menu** to leave.

### Scoring

Each accepted answer has a base rarity from 1 to 30. Standard power is `max(1, floor(base rarity / matching submissions))`. Missing answers get 0. Two players who submit Rambutan, with a base rarity of 25, each receive 12 points. A player who is alone in submitting Mangosteen receives all 30 of its points.

Answer matching uses lowercase text, removes accent marks, normalizes punctuation and spacing, checks the aliases in the bank, and tries unambiguous common plural endings. Forms such as `mangoes` and `manggo` both map to Mango. Matching answers share their canonical count even if their displayed text differs.

### Special rounds

A special event appears on rounds 3, 6, and 9. Final Standoff applies from round 10 onward. The question screen announces the event before players submit.

| Event | Effect |
| --- | --- |
| High Noon | Shots deal double damage. |
| Saloon Closed | Drinking is disabled. |
| Blind Draw | The leaderboard shows answers. Power Points stay hidden until decisions lock. |
| Follow the Herd | Common and matching answers earn more power. Power is `min(30, max(1, 31 - base rarity) * matching submissions)`. |
| No Man’s Land | Taking cover is disabled. |
| Final Standoff | Drinking is disabled and each cowboy still standing after combat loses 10 unavoidable HP. |

## How the project is organized

- `server.js` runs Express and Socket.IO and connects client requests to the room and game classes.
- `src/classes/` contains player state, room management, round transitions, scoring, and simultaneous resolution.
- `src/actions/` contains the abstract-style `Action` class and its three implementations.
- `src/events/` defines standard and special round rules.
- `src/data/questions.json` contains 32 prompts and 1,000 canonical answers.
- `public/` contains the HTML, CSS, Vanilla JavaScript, Canvas renderer, generated pixel art, and Web Audio synthesizer.
- `public/assets/fonts/` contains the supplied VCR OSD Mono typeface.
- `scripts/generate-assets.js` generates the original PNGs and animation metadata.
- `tests/` contains automated game and Socket.IO tests.
- `docs/` contains the [OOP explanation](docs/OOP.md) and [Mermaid UML diagram](docs/UML.md).

### Add a question

Append a record to `src/data/questions.json` with a unique `id`, a `prompt`, and an `answers` array. A record can look like this:

```json
{
  "id": "bread",
  "prompt": "Name a type of bread.",
  "answers": [
    { "answer": "Baguette", "rarity": 9, "aliases": ["baguettes", "bagette"] },
    { "answer": "Pandesal", "rarity": 15, "aliases": ["pan de sal"] },
    { "answer": "Pumpernickel", "rarity": 27, "aliases": [] }
  ]
}
```

Add enough plausible answers to give players room to surprise one another. Use low rarity values for familiar choices and high ones for unusual choices. Keep spelling variants and accepted synonyms under the same canonical answer. Each normalized form can refer to only one entry within a question. Restart the server to load the updated bank.

### Add a cowboy or animation

Add an entry to the `variants` object in `scripts/generate-assets.js` with a unique avatar ID and a matching palette. Register that ID in `AVATARS` in both `src/classes/Room.js` and `public/js/client.js`. The generator writes a 32 × 32 portrait to `public/assets/characters/{avatar}.png` and a transparent sprite sheet to `public/assets/spritesheets/{avatar}.png`. Keep the foot position and frame dimensions aligned across variants.

The generator's `clips` table sets the number of frames, frame duration in milliseconds, and whether the clip loops. Draw each new pose in the generator's `cowboy()` function. The generator packs frames across columns and writes clip rows to `public/assets/spritesheets/animations.json`, which the renderer uses for playback. Trigger a new clip from `AnimationManager.js` or `GameRenderer.js` when its game state or effect occurs.

```sh
npm run assets
```

## Run the tests

```sh
npm test
```

The tests use Node's built-in runner. The engine tests cover answer normalization and scoring, player health and cover, action validation, simultaneous damage, and phase and winner checks. The Socket.IO tests exercise room and match behavior through real connections.

## Known limitations

- Rooms and matches live in server memory and clear when the server stops. Room codes grant access to anyone holding them.
- Players have a 30-second grace period to reconnect during a match. The server transfers host duties to a connected player when one is available and treats an expired disconnect as a forfeit. A new match or return to the lobby clears offline seats.
- The answer bank is finite. The game can reject plausible answers outside its entries, aliases, and plural handling.
- Disabling special rounds also disables Final Standoff. Matches in this mode can continue for as long as two or more cowboys survive.
- The default setup is for local-network play and uses a single server process. Clients outside the host's network need a reachable deployment.
