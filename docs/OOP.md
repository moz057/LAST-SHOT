# Object-oriented design

LAST SHOT keeps room membership, round progression, player state, scoring, and combat in separate JavaScript classes on the server. The browser renders snapshots and sends player choices. This separation keeps rules consistent across players and allows the game classes to be tested without a browser.

## Encapsulation

- `Player` keeps health, power, shield strength, readiness, connection status, and statistics in private fields. `heal()` caps health at 100 HP, `takeDamage()` floors it at zero, and `resetRound()` clears power and cover. `getStats()` returns a copy of the counters. [Player.js](../src/classes/Player.js)
- `Game` holds answers, decisions, and scores in private maps. `submitAnswer()` and `submitAction()` check the current phase, round number, deadline, and player status before changing those maps. Action submission also checks availability and requires a live opponent for a shot. `snapshot()` exposes submission indicators while inputs are secret and reveals results at the correct stage. [Game.js](../src/classes/Game.js)
- `Room` keeps its roster, session tokens, host, and rematch votes private. `addPlayer()` checks room capacity and name uniqueness, `resume()` restores a matching session, and `snapshot()` projects gameplay and lobby state for the browser. [Room.js](../src/classes/Room.js)

## Inheritance

`Action` is the abstract-style parent of `ShootAction`, `HealAction`, and `BlockAction`. The parent constructor rejects direct instantiation. Each child calls `super()` with its action kind, inherits the `effect()` helper, and overrides `execute()`. The helper gives each effect a consistent shape and defaults the target to the acting player. [Action classes](../src/actions/)

## Polymorphism

`RoundResolver.resolve()` finds an action object by its kind and calls the same `execute(actor, decision, rules)` method on it. Each subclass returns different effect data. Shoot specifies an opponent and damage, Drink specifies healing, and Take Cover specifies protection. All effects are collected from the starting roster before any damage is applied. That lets two cowboys shoot each other in the same round even if both shots are lethal. [RoundResolver.js](../src/classes/RoundResolver.js)

## Abstraction

- `Question.match()` resolves raw text to a canonical answer and rarity. Callers use the same method for exact text, configured aliases, automatically recognized plurals, autocorrected misspellings, and partial answers with the category word implied (in [partialMatch.js](../src/classes/partialMatch.js)). The edit-distance search and the list of real words it must not change stay private to the class. [Question.js](../src/classes/Question.js)
- `QuestionManager.next()` deals a question from a shuffled deck and reshuffles when the deck runs out. `ScoreCalculator.evaluate()` groups submissions by canonical answer and applies the selected scoring profile. [QuestionManager.js](../src/classes/QuestionManager.js) · [ScoreCalculator.js](../src/classes/ScoreCalculator.js)
- `Game.startRound()`, `resolveRound()`, and `checkWinner()` give callers operations for starting a round, resolving locked decisions, and finding a winner or draw. The game owns phase transitions, deadlines, and fallback decisions. [Game.js](../src/classes/Game.js)
- `RoundResolver.resolve()` coordinates healing, shield absorption, simultaneous damage, Final Standoff damage, and round cleanup. It returns a single set of per-player outcomes for the renderer. [RoundResolver.js](../src/classes/RoundResolver.js)

## Composition and the server boundary

`Room` creates a `Game` and a fresh `QuestionManager` at the start of a match. The game uses its players, question manager, score calculator, and round resolver to carry out a round. `RoundEvent` supplies settings for the round, such as the available actions and the shot multiplier. The socket handlers validate the session, then call the matching room method. The browser receives public snapshots after each authoritative change. [RoundEvent.js](../src/events/RoundEvent.js) · [server.js](../server.js)

Suppose a cowboy with 45 cover faces one 30-power shot and one 20-power shot. The three actions contribute effects through the shared `execute()` interface. `RoundResolver` subtracts cover from the combined damage and applies the remaining 5 HP loss through the target's `takeDamage()` method. The animation plays the outcome from the report.

In the browser, `GameRenderer.setView()` takes a public snapshot and uses `AnimationManager.draw()` to choose frames from the generated sprite sheets. The browser passes a sound callback to the renderer so that visual cues can call `AudioManager.play()`. The audio manager keeps its audio graph and mix settings private and provides separate controls for music and effects. [GameRenderer.js](../public/js/GameRenderer.js) · [AnimationManager.js](../public/js/AnimationManager.js) · [AudioManager.js](../public/js/AudioManager.js)

See the [Mermaid class diagram](UML.md) for class relationships.
