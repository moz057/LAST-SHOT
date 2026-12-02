# UML class diagram

## Server

```mermaid
classDiagram
    class Room {
        -Map entries
        -Game game
        -Set rematchVotes
        +addPlayer(profile, socketId)
        +resume(token, socketId)
        +start(player)
        +voteRematch(player)
        +snapshot()
    }
    class Game {
        -Map answers
        -Map decisions
        -Map scores
        -RoundEvent rules
        +startRound()
        +submitAnswer(player, answer, round)
        +submitAction(player, decision, round)
        +resolveRound()
        +checkWinner()
        +snapshot()
    }
    class Player {
        -number health
        -number power
        -number shield
        -Object stats
        +getHealth()
        +isAlive()
        +heal(amount)
        +addShield(amount)
        +absorbDamage(amount)
        +takeDamage(amount)
        +resetRound()
    }
    class QuestionManager {
        -Array deck
        +next()
    }
    class Question {
        -Map answers
        +match(value)
        +pickAnswer(random)
        +toPublic()
    }
    class ScoreCalculator {
        +evaluate(question, submissions, profile)
    }
    class RoundEvent {
        +Array availableActions
        +number shootMultiplier
        +number stormDamage
        +boolean blind
        +toPublic()
    }
    class RoundResolver {
        -Map actions
        +resolve(players, decisions, rules)
    }
    class Action {
        <<abstract>>
        +string kind
        +effect(actor, fields)
        +execute(actor, decision, rules)*
    }
    class ShootAction {
        +execute(actor, decision, rules)
    }
    class HealAction {
        +execute(actor)
    }
    class BlockAction {
        +execute(actor)
    }
    Room "1" *-- "0..1" Game : creates
    Room "1" o-- "0..6" Player : seats
    Game "1" --> "2..6" Player : plays with
    Game *-- QuestionManager : draws prompts
    Game *-- ScoreCalculator : calculates power
    Game *-- RoundResolver : resolves actions
    Game --> RoundEvent : applies rules
    QuestionManager "1" *-- "1..*" Question : shuffles
    ScoreCalculator ..> Question : matches
    RoundResolver "1" *-- "3" Action : dispatches
    RoundResolver ..> Player : applies effects
    RoundResolver ..> RoundEvent : uses rules
    Action <|-- ShootAction
    Action <|-- HealAction
    Action <|-- BlockAction
```

## Browser

```mermaid
classDiagram
    class GameRenderer {
        -AnimationManager animation
        +setView(next)
        +destroy()
    }
    class AnimationManager {
        +load()
        +draw(context, pose)
    }
    class AudioManager {
        +unlock()
        +setOption(name, value)
        +play(cue)
    }
    GameRenderer *-- AnimationManager : draws sprite frames
    GameRenderer ..> AudioManager : requests cues through callback
```

## Round and rendering flow

```mermaid
sequenceDiagram
    participant C as Browser client
    participant S as Socket.IO handlers
    participant R as Room
    participant G as Game
    participant Q as ScoreCalculator
    participant X as RoundResolver
    C->>S: Submit answer and round number
    S->>R: Forward answer for authenticated seat
    R->>G: Lock answer for this round
    Note over C,G: Public snapshots show submission status
    G->>Q: Evaluate after all answers or deadline
    Q-->>G: Canonical matches and power
    C->>S: Submit action and optional target
    S->>R: Forward decision for authenticated seat
    R->>G: Lock validated action
    G->>X: Resolve all locked actions at once
    X-->>G: Effects, remaining health, and eliminations
    G-->>R: Report state change
    R-->>S: Provide public room snapshot
    S-->>C: Publish resolution
    Note over C: Renderer plays sprites and sounds
```
