export class ScoreCalculator {
  evaluate(question, submissions, profile = 'rarity') {
    const counts = new Map();
    const results = new Map();
    for (const [id, answer] of submissions) {
      const accepted = question.match(answer);
      results.set(id, { answer, accepted, count: 0, power: 0, unique: false });
      if (accepted) counts.set(accepted.key, (counts.get(accepted.key) ?? 0) + 1);
    }
    for (const result of results.values()) {
      if (!result.accepted) continue;
      const rarity = result.accepted.rarity;
      result.count = counts.get(result.accepted.key);
      result.unique = result.count === 1;
      result.power = profile === 'herd'
        ? Math.min(30, Math.max(1, 31 - rarity) * result.count)
        : Math.max(1, Math.floor(rarity / result.count));
    }
    return results;
  }
}
