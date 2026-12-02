import { AnimationManager, loadImage } from './AnimationManager.js';

const WIDTH = 400;
const HEIGHT = 164;
const FEET = 132;
const FIRE = 180;
const BULLET_FLIGHT = 520;
const SHOT_IMPACT = FIRE + BULLET_FLIGHT;
const TONIC_EFFECT = 400;
const IMPACT = 470;
const ELIMINATION = 850;
const END_OF_EFFECTS = 1760;
const NUMBER_RISE = 650;
const HIT_SHAKE = [4, -4, 3, -2, 1];
const COVER_READY = 315;
const moveClips = {
  shoot: { duration: FIRE + BULLET_FLIGHT, still: 210, soundAt: FIRE },
  drink: { duration: 720, still: 280, soundAt: 95 },
  cover: { duration: COVER_READY, still: COVER_READY, soundAt: 220 },
};
const gold = '#ffe397';
const dark = '#3e2930';
const confetti = ['#f7c464', '#fff0ad', '#b55a4e', '#679482', '#e19765'];
const artwork = {
  town: 'backgrounds/town', cloud: 'environment/cloud', sign: 'environment/saloon-sign',
  dust: 'effects/dust', weed: 'effects/tumbleweed', tombstone: 'effects/tombstone', flash: 'effects/flash'
};

function slotsFor(players) {
  return [...players].sort((left, right) => left.seat - right.seat).map((player, index) => ({
    player, x: Math.round((index + 1) * WIDTH / (players.length + 1))
  }));
}

// Presentation reads server outcomes. Animation timing never changes combat state.
export class GameRenderer {
  #canvas;
  #context;
  #onTarget;
  #onSound;
  #onMoveEffect;
  #animation = new AnimationManager();
  #images = {};
  #motion = matchMedia('(prefers-reduced-motion: reduce)');
  #view = { mode: 'menu', players: [], phase: '', round: 0 };
  #slots = [];
  #move;
  #resolution;
  #celebration;
  #played = new Set();
  #frame;

  constructor(canvas, { onTarget, onSound, onMoveEffect } = {}) {
    this.#canvas = canvas;
    this.#context = canvas.getContext('2d', { alpha: true });
    this.#onTarget = onTarget;
    this.#onSound = onSound;
    this.#onMoveEffect = onMoveEffect;
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    canvas.addEventListener('click', this.#select);
    Promise.all(Object.entries(artwork).map(async ([name, file]) => {
      this.#images[name] = await loadImage(`/assets/${file}.png`);
    }));
    this.#animation.load().catch(error => console.error(error));
    this.#frame = requestAnimationFrame(this.#draw);
  }

  setView(next) {
    const previous = this.#view;
    this.#view = { ...previous, ...next };
    if (next.players) this.#slots = slotsFor(next.players);
    if (this.#view.mode !== 'game' || this.#view.round < previous.round) {
      this.#resolution = undefined;
      this.#played.clear();
    }
    const reveal = this.#view.phase === 'move-reveal' && this.#view.mode === 'game' ? this.#view.moveReveal : null;
    const entry = reveal?.entries.at(-1);
    if (!entry) {
      this.#move = undefined;
    } else if (this.#move?.id !== entry.id || this.#move.revealedAt !== reveal.revealedAt) {
      this.#move = {
        ...entry, revealedAt: reveal.revealedAt,
        start: performance.now() - Math.max(0, this.#view.serverNow - reveal.revealedAt),
        sounded: false,
      };
    }
    if (this.#view.mode === 'end' && previous.mode !== 'end') {
      this.#celebration = performance.now();
      if (this.#view.winnerId) this.#onSound?.('victory');
    }
    const resolution = this.#view.resolution;
    if (this.#view.mode === 'game' && resolution && resolution.round === this.#view.round && this.#resolution?.round !== resolution.round) {
      this.#played.clear();
      const elapsed = this.#view.phase === 'resolution'
        ? Math.max(0, this.#view.serverNow - this.#view.phaseStartedAt)
        : END_OF_EFFECTS;
      this.#resolution = {
        round: resolution.round,
        start: performance.now() - elapsed,
        players: new Map(resolution.players.map(result => [result.id, result]))
      };
    }
  }

  destroy() {
    cancelAnimationFrame(this.#frame);
    this.#canvas.removeEventListener('click', this.#select);
  }

  #select = event => {
    const { mode, selfId, phase, canTarget } = this.#view;
    if (mode !== 'game' || !(canTarget ?? phase === 'decision')) return;
    const box = this.#canvas.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width * WIDTH;
    const y = (event.clientY - box.top) / box.height * HEIGHT;
    if (y < FEET - 38 || y > FEET + 6) return;
    const hit = this.#slots.find(slot => Math.abs(slot.x - x) <= 18);
    if (hit?.player.alive && hit.player.id !== selfId) this.#onTarget?.(hit.player.id);
  };

  #draw = now => {
    this.#frame = requestAnimationFrame(this.#draw);
    if (!this.#images.town || this.#canvas.getClientRects().length === 0) return;
    const ctx = this.#context;
    const { mode, round } = this.#view;
    const reduced = this.#view.reducedMotion ?? this.#motion.matches;
    const scene = mode === 'game' && this.#resolution?.round === round ? this.#resolution : null;
    const elapsed = scene ? Math.max(0, now - scene.start) : Infinity;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.#images.town, 0, 0);
    ctx.save();
    this.#atmosphere(reduced ? 0 : now);
    if (mode === 'menu') this.#menu(now, reduced);
    if (mode === 'game') this.#arena(now, scene, elapsed, reduced);
    if (mode === 'end') this.#end(now, reduced);
    ctx.restore();
    this.#canvas.classList.add('is-painted');
  };

  #atmosphere(now) {
    const ctx = this.#context;
    const { cloud, sign, dust, weed } = this.#images;
    if (cloud) {
      ctx.globalAlpha = 0.64;
      ctx.drawImage(cloud, Math.round((now / 180 + 105) % 490 - 55), 34);
      ctx.drawImage(cloud, Math.round((now / 240 + 248) % 510 - 55), 13, 40, 9);
      ctx.globalAlpha = 1;
    }
    if (sign) ctx.drawImage(sign, 357 + Math.round(Math.sin(now / 500)), 75);
    if (dust) {
      ctx.globalAlpha = 0.52;
      ctx.drawImage(dust, Math.floor((now / 68 + 183) % 445) - 22, 123);
      ctx.drawImage(dust, Math.floor((now / 88 + 61) % 422) - 19, 143);
      ctx.globalAlpha = 1;
    }
    if (now && weed && now % 23500 < 5150) {
      const progress = (now % 23500) / 5150;
      const x = Math.round(426 * progress - 13);
      const y = 145 - Math.round(Math.abs(Math.sin(progress * 34)) * 4);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.floor(progress * 34) * Math.PI / 8);
      ctx.drawImage(weed, -7, -7, 14, 14);
      ctx.restore();
    }
  }

  #menu(now, reduced) {
    const avatar = this.#view.avatar ?? 'bandit';
    const escorts = ['sheriff', 'outlaw', 'gambler'].filter(other => other !== avatar);
    const cowboys = [
      { avatar: escorts[0], x: 237, feet: 133, scale: 1, offset: 215 },
      { avatar: escorts[1], x: 334, feet: 139, scale: 1.125, offset: 373, flip: true },
      { avatar, x: 286, feet: 147, scale: 1.625, offset: 0 }
    ];
    for (const cowboy of cowboys) {
      this.#shadow(cowboy.x, cowboy.feet, cowboy.scale);
      this.#animation.draw(this.#context, { ...cowboy, elapsed: reduced ? 0 : now + cowboy.offset });
    }
  }

  #arena(now, scene, elapsed, reduced) {
    const ctx = this.#context;
    const { selfId, targetId } = this.#view;
    const active = scene && elapsed < END_OF_EFFECTS;
    const move = this.#move;
    const moveElapsed = move ? Math.max(0, now - move.start) : 0;
    const effectElapsed = moveElapsed - (move?.kind === 'shoot' ? SHOT_IMPACT : TONIC_EFFECT);
    const showingMoveEffect = Number.isFinite(move?.healthAfter) && effectElapsed >= 0;
    const affectedId = showingMoveEffect ? move.targetId ?? move.id : null;
    const shakeOffset = reduced ? 0 : HIT_SHAKE[Math.floor((elapsed - IMPACT) / 44)] ?? 0;
    const revealed = this.#view.moveReveal?.entries ?? [];
    const locations = new Map(this.#slots.map(slot => [slot.player.id, slot]));
    if (active) this.#resolutionSounds(scene.players, elapsed);
    if (move) this.#moveSound(move, moveElapsed);
    if (showingMoveEffect && !move.applied) {
      move.applied = true;
      this.#onMoveEffect?.(move);
      if (effectElapsed < 230) {
        if (move.breaksCover) this.#onSound?.('break');
        else if (move.blocked) this.#onSound?.('block');
        if (move.damage) this.#onSound?.('impact');
        if (move.healed) this.#onSound?.('heal');
      }
    }
    for (const { player, x } of this.#slots) {
      const effect = active ? scene.players.get(player.id) : undefined;
      const acting = move?.id === player.id;
      const coverBroken = revealed.some(entry => entry.targetId === player.id && entry.breaksCover
        && (entry.id !== move?.id || showingMoveEffect));
      if (player.alive || effect?.eliminated) {
        this.#shadow(x, FEET, 1);
        if (acting || player.id === selfId) this.#marker(x, FEET + 3, gold);
        if (player.alive && (player.id === targetId || player.id === move?.targetId)) this.#target(x);
        const target = locations.get(acting ? move.targetId : effect?.targetId);
        const flip = target ? x > target.x : x > WIDTH / 2;
        let pose = this.#resultPose(effect, elapsed, now + x * 3, reduced);
        if (acting) {
          const timing = moveClips[move.kind];
          if (reduced || moveElapsed < timing.duration || move.kind === 'cover') {
            pose = { clip: move.kind, elapsed: reduced ? timing.still : moveElapsed };
          }
        } else if (!coverBroken && move?.reactWithCover && move.targetId === player.id) {
          pose = { clip: 'cover', elapsed: reduced ? COVER_READY : moveElapsed };
        } else if (!coverBroken && revealed.some(entry => (entry.id === player.id && entry.kind === 'cover')
          || (entry.targetId === player.id && entry.reactWithCover))) {
          pose = { clip: 'cover', elapsed: COVER_READY };
        }
        const hitByMove = affectedId === player.id && move.damage > 0;
        const moveShake = reduced ? 0 : (HIT_SHAKE[Math.floor(effectElapsed / 44)] ?? 0);
        if (affectedId === player.id && move.breaksCover && effectElapsed < 380) {
          pose = { clip: 'break', elapsed: reduced ? 285 : effectElapsed };
        } else if (hitByMove && effectElapsed < 230) {
          pose = { clip: 'hit', elapsed: reduced ? 0 : effectElapsed };
        }
        const offset = hitByMove ? moveShake : effect?.storm > 0 ? shakeOffset : 0;
        this.#animation.draw(ctx, { avatar: player.avatar, x: x + offset, flip, feet: FEET, ...pose });
      } else if (this.#images.tombstone) {
        this.#shadow(x, FEET, 0.65);
        ctx.drawImage(this.#images.tombstone, x - 10, FEET - 20);
      }
    }
    if (move?.kind === 'shoot' && !reduced) {
      this.#projectile(locations.get(move.id)?.x, locations.get(move.targetId)?.x, moveElapsed);
    }
    if (showingMoveEffect) {
      const target = locations.get(affectedId);
      if (target) {
        const result = { storm: 0, damage: 0, ...move };
        this.#resultParticles(target.x, result, IMPACT + effectElapsed, reduced);
        this.#numbers(target.x, result, IMPACT + effectElapsed, reduced);
      }
    }
    if (!scene) return;
    for (const [id, result] of scene.players) {
      const source = locations.get(id);
      if (!source) continue;
      if (active) this.#resultParticles(source.x, { ...result, damage: result.storm, blocked: 0 }, elapsed, reduced);
      this.#numbers(source.x, result, elapsed, reduced);
    }
  }

  #resultPose(result, elapsed, idleTime, reduced) {
    if (!result) return { clip: 'idle', elapsed: reduced ? 0 : idleTime };
    if (result.eliminated && elapsed >= ELIMINATION) return { clip: 'elimination', elapsed: elapsed - ELIMINATION };
    if (result.storm > 0 && elapsed >= IMPACT && elapsed <= IMPACT + 270) return { clip: 'hit', elapsed: elapsed - IMPACT };
    if (result.kind === 'cover' && result.blocked < result.shield && elapsed < IMPACT + 550) {
      return { clip: 'cover', elapsed: COVER_READY };
    }
    return { clip: 'idle', elapsed: reduced ? 0 : idleTime };
  }

  #moveSound(move, elapsed) {
    if (move.sounded || elapsed < moveClips[move.kind].soundAt) return;
    move.sounded = true;
    if (elapsed < 850) {
      if (move.reactWithCover) this.#onSound?.('cover');
      this.#onSound?.(move.kind);
    }
  }

  #resolutionSounds(players, elapsed) {
    const results = [...players.values()];
    if (elapsed >= IMPACT && results.some(result => result.storm > 0)) this.#sound('impact');
    if (elapsed >= ELIMINATION && results.some(result => result.eliminated)) this.#sound('elimination');
  }

  #sound(key) {
    if (this.#played.has(key)) return;
    this.#played.add(key);
    this.#onSound?.(key);
  }

  #projectile(x, targetX, elapsed) {
    const flightTime = elapsed - FIRE;
    if (x === undefined || targetX === undefined || flightTime < 0 || flightTime >= BULLET_FLIGHT) return;
    const ctx = this.#context;
    const direction = Math.sign(targetX - x);
    const origin = x + direction * 16;
    const progress = flightTime / BULLET_FLIGHT;
    const bulletX = Math.round(origin + (targetX - origin) * progress);
    if (flightTime < 85 && this.#images.flash) ctx.drawImage(this.#images.flash, origin - 7, FEET - 25);
    const bulletY = FEET - 18;
    const trailX = direction > 0 ? bulletX - 13 : bulletX + 3;
    ctx.fillStyle = '#965734';
    ctx.fillRect(trailX, bulletY, 10, 2);
    ctx.fillStyle = dark;
    ctx.fillRect(bulletX - 4, bulletY - 2, 8, 5);
    ctx.fillStyle = '#efad60';
    ctx.fillRect(bulletX - 3, bulletY - 1, 6, 3);
    ctx.fillStyle = '#fff5b7';
    ctx.fillRect(bulletX - 2, bulletY - 1, 4, 2);
  }

  #resultParticles(x, result, elapsed, reduced) {
    const ctx = this.#context;
    if (!reduced && elapsed >= IMPACT && elapsed < IMPACT + 230 && (result.damage > 0 || result.blocked > 0)) {
      const p = (elapsed - IMPACT) / 230;
      this.#impact(x, p, result);
    }
    if (!reduced && result.eliminated && elapsed >= ELIMINATION && elapsed < ELIMINATION + 260) {
      const p = (elapsed - ELIMINATION) / 260;
      for (let index = 0; index < 6; index++) {
        ctx.fillStyle = index % 2 ? '#ecc082' : '#af6848';
        const offset = (index - 2.5) * (4 + p * 12);
        ctx.fillRect(Math.round(x + offset), FEET - Math.round(Math.sin(p * Math.PI) * (index % 3 + 2)), 3, 2);
      }
    }
  }

  #impact(x, progress, result) {
    const ctx = this.#context;
    ctx.globalAlpha = (1 - progress) * 0.61;
    if (result.damage > 0) {
      ctx.fillStyle = '#d85e52';
      ctx.fillRect(x - 10, FEET - 24, 20, 22);
    }
    for (let index = 0; index < 5; index++) {
      ctx.fillStyle = index % 2 ? '#ffe39c' : result.blocked > 0 ? '#e59d62' : '#b5644b';
      const spread = Math.round((index - 2) * (progress * 10 + 2));
      ctx.fillRect(x + spread, FEET - 12 - Math.round((index + 1) * progress * 6), 2, 2);
    }
    ctx.globalAlpha = 1;
  }

  #numbers(x, result, elapsed, reduced) {
    if (elapsed < IMPACT) return;
    const damage = result.damage + result.storm;
    const secondary = result.healed ? `+${result.healed}` : result.blocked ? `${result.blocked} BLK` : '';
    if (!damage && !secondary) return;

    const progress = Math.min(1, (elapsed - IMPACT) / NUMBER_RISE);
    // The space just beyond the sprite's boots is below the HUD and clear of the next cowboy.
    const left = x + 18;
    const width = Math.min(44, WIDTH - left - 4);
    const baseline = FEET + 19 - (reduced ? 0 : Math.round(4 * progress));
    const ctx = this.#context;
    ctx.save();
    ctx.textAlign = 'left';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#291714';
    if (damage) {
      ctx.font = '18px "VCR OSD Mono", monospace';
      ctx.fillStyle = '#ffb899';
      ctx.strokeText(`-${damage}`, left, baseline, width);
      ctx.fillText(`-${damage}`, left, baseline, width);
    }
    if (secondary) {
      ctx.font = '12px "VCR OSD Mono", monospace';
      ctx.fillStyle = result.healed ? '#cceca6' : '#ffdb96';
      const y = damage ? baseline + 11 : baseline;
      ctx.strokeText(secondary, left, y, width);
      ctx.fillText(secondary, left, y, width);
    }
    ctx.restore();
  }

  #marker(x, y, color) {
    const ctx = this.#context;
    ctx.fillStyle = dark;
    ctx.fillRect(x - 10, y + 1, 20, 2);
    ctx.fillStyle = color;
    ctx.fillRect(x - 9, y, 18, 1);
    ctx.fillRect(x - 4, y + 1, 8, 1);
  }

  #target(x) {
    const ctx = this.#context;
    const y = FEET - 31;
    ctx.fillStyle = dark;
    ctx.fillRect(x - 17, y, 8, 2);
    ctx.fillRect(x + 9, y, 8, 2);
    ctx.fillRect(x - 17, y, 2, 7);
    ctx.fillRect(x + 15, y, 2, 7);
    ctx.fillStyle = '#ffb17f';
    ctx.fillRect(x - 16, y, 7, 1);
    ctx.fillRect(x + 9, y, 7, 1);
    ctx.fillRect(x - 16, y, 1, 6);
    ctx.fillRect(x + 15, y, 1, 6);
  }

  #shadow(x, feet, scale) {
    const ctx = this.#context;
    ctx.fillStyle = '#7d4b44';
    const width = Math.round(24 * scale);
    ctx.fillRect(Math.round(x - width / 2), feet - 1, width, 2);
    ctx.fillRect(Math.round(x - width / 2) + 3, feet - 2, width - 6, 4);
  }

  #end(now, reduced) {
    const winner = this.#view.players.find(player => player.id === this.#view.winnerId);
    if (!winner) return;
    const elapsed = Math.max(0, now - this.#celebration);
    const ctx = this.#context;
    const x = 200;
    ctx.fillStyle = 'rgba(73, 41, 47, 0.35)';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    if (!reduced) {
      for (let index = 0; index < 48; index++) {
        const y = (index * 19 + elapsed * (0.022 + index % 4 * 0.008)) % 170 - 7;
        const spread = (index * 59) % 360 + 20 - WIDTH / 2;
        ctx.fillStyle = confetti[index % confetti.length];
        ctx.fillRect(Math.round(x + spread + Math.sin((y + index) / 15) * 8), Math.round(y), 2 + index % 3, 2);
      }
    }
    this.#shadow(x, 144, 2.5);
    this.#animation.draw(ctx, { avatar: winner.avatar, clip: 'victory', elapsed: reduced ? 0 : elapsed, x, feet: 144, scale: 2.5 });
  }
}
