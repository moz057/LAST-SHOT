function loadImage(url) {
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

// The renderer asks for named clips; the manager hides frame timing and sheet offsets.
export class AnimationManager {
  #metadata;
  #sheets = new Map();
  #loading;

  load() {
    this.#loading ??= this.#loadSheets();
    return this.#loading;
  }

  async #loadSheets() {
    const response = await fetch('/assets/spritesheets/animations.json');
    if (!response.ok) throw new Error(`Animation metadata returned ${response.status}`);
    this.#metadata = await response.json();
    await Promise.all(this.#metadata.avatars.map(async avatar => {
      const image = await loadImage(`/assets/spritesheets/${avatar}.png`);
      if (image) this.#sheets.set(avatar, image);
    }));
  }

  draw(context, { avatar, clip = 'idle', elapsed = 0, x, feet, scale = 1, flip = false }) {
    const sheet = this.#sheets.get(avatar) ?? this.#sheets.get('bandit');
    if (!sheet) return;
    const { frameWidth, frameHeight, clips } = this.#metadata;
    const animation = clips[clip] ?? clips.idle;
    const offset = Math.floor(Math.max(0, elapsed) / animation.frameMs);
    const frame = animation.loop ? offset % animation.count : Math.min(animation.count - 1, offset);
    const width = Math.round(frameWidth * scale);
    const height = Math.round(frameHeight * scale);

    context.save();
    context.translate(Math.round(x - width / 2) + (flip ? width : 0), Math.round(feet - height));
    if (flip) context.scale(-1, 1);
    context.drawImage(sheet, frame * frameWidth, animation.row * frameHeight, frameWidth, frameHeight, 0, 0, width, height);
    context.restore();
  }
}

export { loadImage };
