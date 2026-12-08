export const ANSWER_REVEAL_BEATS = Object.freeze({ intro: 300, row: 2_000, hold: 3_000 });

export function revealInOrder(total, { intro, row, hold, windup = 0 }, requestedDuration, onShow, onComplete, onWindup) {
  const naturalDuration = intro + row * Math.max(0, total - 1) + hold + (total ? windup : 0);
  const duration = requestedDuration ?? naturalDuration;
  const scale = duration / naturalDuration;
  const readTime = Math.round(hold * scale);
  let revealed = 0;
  let timer;

  function startWindup() {
    timer = setTimeout(showNext, windup * scale).unref();
    onWindup?.();
  }

  function queueNext(delay) {
    const next = windup && revealed === total - 1 ? startWindup : showNext;
    return setTimeout(next, delay * scale).unref();
  }

  // Chain the timers so a late event-loop tick cannot release several rows together.
  function showNext() {
    revealed++;
    const revealedAt = Date.now();
    const more = revealed < total;
    timer = more ? queueNext(row) : setTimeout(onComplete, readTime).unref();
    onShow(revealed, revealedAt, more ? null : revealedAt + readTime);
  }

  timer = total ? queueNext(intro) : setTimeout(onComplete, duration).unref();
  return { duration, cancel: () => clearTimeout(timer) };
}
