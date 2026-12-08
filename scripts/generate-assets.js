import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const assets = new URL('../public/assets/', import.meta.url);
const ink = '#302025';
const clear = [0, 0, 0, 0];
const colors = new Map();

function rgba(hex) {
  if (hex === null) return clear;
  if (!colors.has(hex)) {
    colors.set(hex, [...Buffer.from(hex.slice(1), 'hex'), 255]);
  }
  return colors.get(hex);
}

class PixelImage {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = Buffer.alloc(width * height * 4);
  }

  rect(x, y, width, height, color) {
    const pixel = rgba(color);
    for (let row = Math.max(0, y); row < Math.min(this.height, y + height); row++) {
      for (let col = Math.max(0, x); col < Math.min(this.width, x + width); col++) {
        this.data.set(pixel, (row * this.width + col) * 4);
      }
    }
  }

  poly(points, color) {
    const top = Math.max(0, Math.min(...points.map(([, y]) => y)));
    const bottom = Math.min(this.height, Math.max(...points.map(([, y]) => y)));
    for (let y = top; y < bottom; y++) {
      const cuts = [];
      const scan = y + 0.5;
      for (let index = 0; index < points.length; index++) {
        const [x1, y1] = points[index];
        const [x2, y2] = points[(index + 1) % points.length];
        if ((y1 > scan) !== (y2 > scan)) cuts.push(x1 + (scan - y1) * (x2 - x1) / (y2 - y1));
      }
      cuts.sort((a, b) => a - b);
      for (let index = 0; index + 1 < cuts.length; index += 2) {
        const x = Math.round(cuts[index]);
        this.rect(x, y, Math.round(cuts[index + 1]) - x, 1, color);
      }
    }
  }

  ellipse(x, y, radiusX, radiusY, color) {
    for (let dy = -radiusY; dy <= radiusY; dy++) {
      const dx = Math.floor(radiusX * Math.sqrt(1 - (dy / radiusY) ** 2));
      this.rect(x - dx, y + dy, dx * 2 + 1, 1, color);
    }
  }

  blit(image, x, y) {
    for (let row = 0; row < image.height; row++) {
      for (let col = 0; col < image.width; col++) {
        const source = (row * image.width + col) * 4;
        if (image.data[source + 3] && y + row >= 0 && y + row < this.height && x + col >= 0 && x + col < this.width) {
          image.data.copy(this.data, ((y + row) * this.width + x + col) * 4, source, source + 4);
        }
      }
    }
  }
}

const crcTable = Array.from({ length: 256 }, (_, start) => {
  let value = start;
  for (let index = 0; index < 8; index++) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function chunk(type, content) {
  const chunkData = Buffer.concat([Buffer.from(type), content]);
  let crc = 0xFFFFFFFF;
  for (const byte of chunkData) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(content.length);
  const trailer = Buffer.alloc(4);
  trailer.writeUInt32BE((crc ^ 0xFFFFFFFF) >>> 0);
  return Buffer.concat([header, chunkData, trailer]);
}

function save(image, directory, name) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header[8] = 8;
  header[9] = 6;
  const rowSize = image.width * 4;
  const scanlines = Buffer.alloc((rowSize + 1) * image.height);
  for (let row = 0; row < image.height; row++) image.data.copy(scanlines, row * (rowSize + 1) + 1, row * rowSize, (row + 1) * rowSize);
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(scanlines, { level: 9 })), chunk('IEND', Buffer.alloc(0))
  ]);
  const output = new URL(`${directory}/`, assets);
  mkdirSync(output, { recursive: true });
  writeFileSync(new URL(`${name}.png`, output), png);
}

function drawMatrix(image, x, y, rows, palette) {
  for (const [row, pixels] of rows.entries()) {
    for (const [column, key] of Array.from(pixels).entries()) {
      if (key !== '.') image.rect(x + column, y + row, 1, 1, palette[key]);
    }
  }
}

function seededRandom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

// Each 16 px item has its own bright silhouette for legibility at small sizes.
const commonItemPalette = {
  x: ink, w: '#fff1ca', a: '#ffd67a', g: '#9db494', e: '#4b7667',
  b: '#864b39', c: '#ce8950', y: '#b5946f', s: '#f4cba9', h: '#e27056', r: '#a9403d',
  t: '#bab2a0', d: '#705f60', f: '#f2a749'
};

const itemPatterns = {
  revolver: [
    '...xx.........', '...xtxxxxxxx..', '..xwwtttttttx.', '..xttttdddddx.', '.xxdddxxxxxx..',
    '.xbsx.xx......', '.xbx.x.x......', 'xbx.x.x.......', 'xbsxxx........', 'xbx...........', '.xx...........'
  ],
  tonic: [
    '...xxxx...', '...xcbx...', '...xwx....', '...xtx....', '..xwttx...', '.xwggeex..',
    '.xggwexx..', '.xgwwwex..', '.xggwexx..', '.xeggeex..', '..xxxxxx..'
  ],
  barrel: [
    '..xxxxxxxx..', '.xccccycccx.', 'xttttttttttx', 'xcbccyccbbx', 'xcbccyccbbx',
    'xcbccyccbbx', 'xcbccyccbbx', 'xcbccyccbbx', 'xdddddddddx', '.xbbbbbbbx.', '..xxxxxxxx..'
  ],
  badge: [
    '.....xx.....', '.x..xaax..x.', 'xaxxawaxxax', 'xwaaaaaaaax', '.xawaftaax.',
    '..xawaax....', '.xawwfax....', 'xwaaafaax...', 'xaxxafxax...', '.x..xx..x...'
  ],
  bullet: [
    '.xxxxxxx...', 'xwwaaaaaxx.', 'xwwaafffftx', 'xaaaafffftx', 'xfffxxxxx..', '.xxx.......'
  ],
  heart: [
    '.xxx...xxx.', 'xhhhx.xhhhx', 'xhhrhxhhhrx', 'xhrrhhrrhrx', 'xhrrrrrrrrx',
    '.xrrrrrrrx.', '..xrrrrrx..', '...xrrrx...', '....xrx....', '.....x.....'
  ],
  shield: [
    '...xxxxx...', '.xxgggeexx.', 'xgwwgggeex', 'xgwgggeeex', 'xgwwggeeex',
    'xggwgeeeex', '.xgggeexx.', '..xgeex...', '...xex....', '....x.....'
  ],
  power: [
    '....xxxx..', '...xwaax..', '..xwaax...', '.xwaaxx...', 'xwaaaffxx.', 'xxxaaffx..',
    '..xaffx...', '..xafx....', '.xafx.....', '.xfx......', '.xx.......'
  ],
  skull: [
    '..xxxxxxx..', '.xwwwwwwwx.', 'xwwwwwwwwwx', 'xwxxwwwxxwx', 'xwxxwwwxxwx',
    'xwwwwxwwwwx', '.xxwwwwwxx.', '..xwxwxwx..', '..xxxxxxx..'
  ]
};

const items = {};
for (const [name, rows] of Object.entries(itemPatterns)) {
  const image = new PixelImage(16, 16);
  drawMatrix(image, Math.floor((16 - Math.max(...rows.map(row => row.length))) / 2), Math.floor((16 - rows.length) / 2), rows, commonItemPalette);
  items[name] = image;
  save(image, 'items', name);
}

const variants = {
  bandit: { hat: '#a45840', light: '#d18358', shade: '#683837', band: '#da5647', outfit: '#b04544', trim: '#e26c51', skin: '#efb680', face: '#cc845d', hair: '#62383c', detail: 'knot' },
  sheriff: { hat: '#605e80', light: '#8c91a6', shade: '#38354c', band: '#d69b59', outfit: '#456483', trim: '#7daeb6', skin: '#e7a26f', face: '#c07356', hair: '#70493f', detail: 'badge' },
  outlaw: { hat: '#5b7351', light: '#8d9b5f', shade: '#3e493c', band: '#dbab56', outfit: '#546946', trim: '#a0ae6d', skin: '#ad6f50', face: '#82503f', hair: '#46312f', detail: 'mask' },
  gunslinger: { hat: '#c29050', light: '#f2c674', shade: '#885c3b', band: '#84443b', outfit: '#bc7b40', trim: '#efc05b', skin: '#f2c08c', face: '#c58858', hair: '#9b613d', detail: 'poncho' },
  gambler: { hat: '#75577c', light: '#a388a0', shade: '#4e3859', band: '#ce795f', outfit: '#714769', trim: '#c19cac', skin: '#ca8a5f', face: '#a2614f', hair: '#4e3547', detail: 'tie' },
  undertaker: { hat: '#474252', light: '#696675', shade: '#373142', band: '#a18b72', outfit: '#484350', trim: '#af9c87', skin: '#e3ba97', face: '#b58775', hair: '#49404b', detail: 'vest' }
};

const clips = {
  idle: { count: 4, frameMs: 200, loop: true },
  shoot: { count: 5, frameMs: 105 },
  drink: { count: 5, frameMs: 140 },
  cover: { count: 4, frameMs: 105 },
  hit: { count: 3, frameMs: 100 },
  break: { count: 4, frameMs: 95 },
  elimination: { count: 6, frameMs: 105 },
  victory: { count: 6, frameMs: 110, loop: true }
};

function drawBarrel(image, x, y, width, height) {
  image.poly([[x + 2, y], [x + width - 2, y], [x + width, y + 3], [x + width, y + height - 3], [x + width - 2, y + height], [x + 2, y + height], [x, y + height - 3], [x, y + 3]], ink);
  image.rect(x + 2, y + 2, width - 4, height - 4, '#ae663e');
  image.rect(x + 3, y + 2, 2, height - 4, '#d7894b');
  image.rect(x + Math.floor(width * 0.58), y + 3, 1, height - 5, '#82422f');
  image.rect(x + width - 4, y + 3, 2, height - 5, '#703c39');
  image.rect(x + 1, y + 4, width - 2, 2, '#5c4a4a');
  image.rect(x + 2, y + 4, width - 4, 1, '#b49875');
  image.rect(x + 1, y + height - 5, width - 2, 2, '#493b40');
  image.rect(x + 2, y + height - 5, 3, 1, '#9e816b');
  image.rect(x + 3, y + 1, width - 6, 1, '#de9a56');
}

function drawTombstone(image, x, y) {
  image.rect(x + 6, y + 5, 4, 14, ink);
  image.rect(x + 7, y + 12, 2, 6, '#8a4c3b');
  image.poly([[x + 1, y + 4], [x + 4, y + 2], [x + 13, y + 2], [x + 16, y + 4], [x + 16, y + 13], [x + 13, y + 15], [x + 4, y + 14], [x + 1, y + 12]], ink);
  image.rect(x + 3, y + 4, 11, 8, '#bc7950');
  image.rect(x + 4, y + 4, 9, 1, '#e39f62');
  image.rect(x + 3, y + 11, 11, 2, '#79483d');
  image.rect(x + 8, y + 6, 1, 5, '#512d2f');
  image.rect(x + 6, y + 7, 5, 1, '#512d2f');
  image.rect(x + 3, y + 7, 1, 1, '#643a37');
  image.rect(x + 13, y + 9, 1, 1, '#643a37');
}

function drawHat(image, variant, x, y, brim = 0) {
  const p = variant;
  const long = p.detail === 'vest' ? 2 : 0;
  image.poly([[x + 5, y + 2 - long], [x + 9, y + 1 - long], [x + 14, y + 2 - long], [x + 20, y - long], [x + 22, y + 3], [x + 23, y + 10], [x + 5, y + 10]], ink);
  image.poly([[x + 7, y + 3 - long], [x + 9, y + 2 - long], [x + 14, y + 4 - long], [x + 20, y + 2 - long], [x + 21, y + 4], [x + 21, y + 9], [x + 7, y + 9]], p.hat);
  image.rect(x + 8, y + 5 - long, 2, 4 + long, p.light);
  image.rect(x + 10, y + 5 - long, 5, 1, p.light);
  image.rect(x + 19, y + 5, 2, 3, p.shade);
  image.rect(x + 7, y + 8, 14, 2, p.band);
  image.poly([[x + 3, y + 9], [x + 23, y + 9], [x + 27 + brim, y + 8], [x + 28 + brim, y + 10], [x + 25, y + 13], [x + 4, y + 14], [x + 1, y + 12], [x + 1, y + 10]], ink);
  image.poly([[x + 3, y + 10], [x + 23, y + 10], [x + 26 + brim, y + 9], [x + 26 + brim, y + 10], [x + 24, y + 12], [x + 5, y + 12], [x + 3, y + 11]], p.hat);
  image.rect(x + 5, y + 11, 9, 1, p.light);
  image.rect(x + 20, y + 11, 4, 1, p.shade);
}

function cowboy(variant, clip, frame) {
  const image = new PixelImage(32, 32);
  const p = variant;
  const bob = clip === 'idle' ? [0, 1, 1, 0][frame] : 0;
  const crouch = clip === 'cover' ? [0, 2, 4, 4][frame] : clip === 'break' ? [4, 3, 1, 0][frame] : 0;
  const rise = clip === 'victory' ? [0, -1, -3, -3, -1, 0][frame] : 0;
  const flinch = clip === 'hit' ? [-2, -1, 0][frame] : 0;
  const fallen = clip === 'elimination';
  if (fallen && frame >= 3) {
    const tombstone = [null, null, null, 33, 20, 12][frame];
    drawTombstone(image, 8, tombstone);
    drawHat(image, p, [-2, -3, -4, -4, -2, -1][frame], [1, 1, 0, 5, 10, 22][frame]);
    if (frame === 5) {
      image.rect(0, 31, 28, 1, null);
      drawTombstone(image, 8, 12);
    }
    return image;
  }

  const bodyY = 19 + crouch + rise + (fallen ? frame * 3 : 0);
  const headY = 2 + bob + crouch + rise + (fallen ? frame * 4 : 0);
  const armLift = clip === 'shoot' ? [2, 6, 8, 6, 4][frame] : 0;
  const drinkLift = clip === 'drink' ? [0, 3, 7, 8, 4][frame] : 0;
  const cheerLift = clip === 'victory' ? [0, 3, 6, 7, 4, 2][frame] : 0;
  const faceX = flinch + (fallen ? -frame : 0);

  image.rect(8, bodyY + 5, 7, 7 - crouch, ink);
  image.rect(17, bodyY + 5, 7, 7 - crouch, ink);
  image.rect(9, bodyY + 7, 5, 3 - Math.min(2, crouch), '#754735');
  image.rect(18, bodyY + 7, 5, 3 - Math.min(2, crouch), '#754735');
  image.rect(10, bodyY + 8, 2, 1, '#b27752');
  image.rect(20, bodyY + 8, 2, 1, '#b27752');
  image.poly([[9, bodyY], [22, bodyY], [24, bodyY + 3], [22, bodyY + 8], [10, bodyY + 8], [7, bodyY + 4]], ink);
  image.rect(10, bodyY + 1, 12, 5, p.outfit);
  image.rect(11, bodyY + 1, 3, 4, p.trim);
  image.rect(11, bodyY + 6, 11, 1, '#57373b');
  image.rect(15, bodyY + 6, 3, 1, '#e5ac66');
  if (p.detail === 'badge') image.rect(20, bodyY + 3, 2, 2, '#ffd270');
  if (p.detail === 'poncho') image.poly([[10, bodyY + 1], [22, bodyY + 1], [22, bodyY + 3], [19, bodyY + 5], [14, bodyY + 5]], p.trim);
  if (p.detail === 'vest') image.rect(15, bodyY + 2, 3, 4, '#e5ca9f');
  if (p.detail === 'tie') image.rect(16, bodyY + 2, 2, 3, '#f0bb86');

  image.rect(7, bodyY + 2 - cheerLift, 5, 6, ink);
  image.rect(8, bodyY + 3 - cheerLift, 3, 3, p.outfit);
  image.rect(8, bodyY + 6 - cheerLift, 3, 1, p.skin);
  image.rect(20, bodyY + 2 - Math.max(armLift, drinkLift, cheerLift), 8, 5, ink);
  image.rect(21, bodyY + 3 - Math.max(armLift, drinkLift, cheerLift), 4, 3, p.trim);
  image.rect(25, bodyY + 3 - Math.max(armLift, drinkLift, cheerLift), 2, 2, p.skin);

  image.poly([[7 + faceX, headY + 9], [24 + faceX, headY + 9], [25 + faceX, headY + 15], [21 + faceX, headY + 19], [11 + faceX, headY + 19], [7 + faceX, headY + 15]], ink);
  image.rect(8 + faceX, headY + 11, 16, 4, p.face);
  image.rect(10 + faceX, headY + 12, 13, 5, p.skin);
  image.rect(9 + faceX, headY + 12, 2, 3, p.hair);
  image.rect(21 + faceX, headY + 16, 2, 1, p.face);
  const blink = clip === 'idle' && frame === 2;
  const hurt = clip === 'hit' || fallen;
  image.rect(13 + faceX, headY + 13, 2, blink ? 1 : 2, ink);
  image.rect(19 + faceX, headY + 13 - (hurt ? 1 : 0), 2, blink ? 1 : 2, ink);
  image.rect(11 + faceX, headY + 16, 2, 1, '#d57562');
  image.rect(17 + faceX, headY + 16, 2, 1, p.face);

  image.rect(11, headY + 17, 10, 2, p.band);
  image.rect(12, headY + 17, 7, 1, p.trim);
  image.rect(19, headY + 18, 3, 1, p.shade);
  if (p.detail === 'knot') image.rect(7, headY + 18, 4, 2, p.band);
  if (p.detail === 'mask') image.rect(11, headY + 16, 11, 3, p.outfit);
  if (!fallen || frame === 0) drawHat(image, p, 1 + faceX, headY - (clip === 'victory' ? [0, 0, 1, 2, 1, 0][frame] : 0));
  if (fallen && frame > 0) drawHat(image, p, 1 - frame * 2, 0);

  if (clip === 'shoot' || (clip !== 'drink' && clip !== 'cover' && clip !== 'break' && !fallen)) {
    const gunY = bodyY + 2 - Math.max(armLift, cheerLift);
    image.rect(24, gunY, 8, 4, ink);
    image.rect(25, gunY + 1, 7, 1, '#c1b2a0');
    image.rect(25, gunY + 2, 6, 1, '#706371');
    image.rect(25, gunY + 3, 2, 2, '#704538');
  }
  if (clip === 'drink') image.blit(items.tonic, 17 - (frame >= 2 ? 2 : 0), bodyY - 5 - drinkLift);
  if (clip === 'cover' && frame > 0) drawBarrel(image, 8, 16 + Math.max(0, 2 - frame) * 3, 17, 15);
  if (clip === 'break') {
    if (frame === 0) drawBarrel(image, 8, 16, 17, 15);
    if (frame > 0) {
      for (const [index, x] of [8, 11, 15, 18, 22].entries()) {
        const y = 17 + (index % 3) * 3 + frame * 2;
        image.rect(x + (index - 2) * frame, y, 2, 8 - frame, '#9c5437');
        image.rect(x + (index - 2) * frame, y, 1, 6 - frame, '#ed9858');
      }
    }
  }
  return image;
}

for (const [name, variant] of Object.entries(variants)) {
  const sheet = new PixelImage(32 * Math.max(...Object.values(clips).map(clip => clip.count)), 32 * Object.keys(clips).length);
  for (const [row, [name, clip]] of Object.entries(clips).entries()) {
    for (let frame = 0; frame < clip.count; frame++) sheet.blit(cowboy(variant, name, frame), frame * 32, row * 32);
  }
  save(sheet, 'spritesheets', name);
  save(cowboy(variant, 'idle', 0), 'characters', name);
}

const metadata = {
  frameWidth: 32, frameHeight: 32, avatars: Object.keys(variants),
  clips: Object.fromEntries(Object.entries(clips).map(([name, clip], row) => [name, { row, ...clip }]))
};
writeFileSync(new URL('spritesheets/animations.json', assets), `${JSON.stringify(metadata, null, 2)}\n`);

const tombstone = new PixelImage(20, 20);
drawTombstone(tombstone, 2, 1);
save(tombstone, 'effects', 'tombstone');

const dust = new PixelImage(18, 9);
dust.rect(3, 4, 13, 2, '#d29265');
dust.rect(7, 2, 5, 2, '#e2a271');
dust.rect(0, 6, 13, 1, '#e2a271');
dust.rect(6, 7, 11, 1, '#b66d51');
save(dust, 'effects', 'dust');

const weed = new PixelImage(16, 16);
weed.ellipse(8, 8, 7, 6, '#754639');
weed.ellipse(8, 8, 5, 4, null);
weed.poly([[2, 7], [5, 4], [11, 2], [14, 6], [9, 5], [7, 8], [10, 11], [13, 11], [12, 13], [7, 13]], '#d6985d');
weed.poly([[5, 4], [8, 3], [11, 6], [13, 9], [11, 12], [8, 10], [5, 11], [3, 10], [6, 7]], '#aa6947');
weed.rect(6, 5, 1, 2, '#f5bb76');
weed.rect(12, 6, 1, 3, '#ecac69');
weed.rect(4, 9, 2, 1, '#e8aa66');
save(weed, 'effects', 'tumbleweed');

const starPalette = { x: '#f3b461', w: '#ffedaa' };
const flash = new PixelImage(15, 15);
drawMatrix(flash, 0, 1, [
  '......x........', '..x...x....x...', '...x..x...x....', '....xxx.xxx....',
  '.....wwx.......', '...xwwwwxx.....', '.xxwwwwwwxxxx..', '...xwwwwxx.....',
  '....xwwx.......', '....xxx.xxx....', '...x..x...x....', '..x...x....x...', '......x........'
], starPalette);
save(flash, 'effects', 'flash');

const townPalette = {
  dark: '#3a2630', wood: '#ae6d4b', shade: '#754639', low: '#8e543e',
  light: '#d39158', sun: '#efb978', glass: '#5b494a', gleam: '#eec581', trim: '#6d3c38', trimLight: '#a4553b'
};

const tinyLetter = {
  A: ['.#.', '#.#', '###', '#.#', '#.#'], B: ['##.', '#.#', '##.', '#.#', '##.'],
  E: ['###', '#..', '##.', '#..', '###'], F: ['###', '#..', '##.', '#..', '#..'],
  H: ['#.#', '#.#', '###', '#.#', '#.#'], I: ['###', '.#.', '.#.', '.#.', '###'],
  K: ['#.#', '#.#', '##.', '#.#', '#.#'], L: ['#..', '#..', '#..', '#..', '###'],
  N: ['#.#', '###', '###', '###', '#.#'], O: ['###', '#.#', '#.#', '#.#', '###'],
  R: ['##.', '#.#', '##.', '#.#', '#.#'], S: ['###', '#..', '###', '..#', '###'], T: ['###', '.#.', '.#.', '.#.', '.#.']
};

function letterSign(image, text, x, y, color, scale) {
  for (const [index, letter] of [...text].entries()) {
    for (const [row, pattern] of tinyLetter[letter].entries()) {
      for (const [column, pixel] of [...pattern].entries()) {
        if (pixel === '#') image.rect(x + (index * 4 + column) * scale, y + row * scale, scale, scale, color);
      }
    }
  }
}

function boards(image, x, y, width, height, palette, orientation = 'horizontal') {
  const { dark, wood, low, light } = palette;
  image.rect(x, y, width, height, wood);
  if (orientation === 'horizontal') {
    for (let row = 0; row < height; row += 5) {
      image.rect(x, y + row, width, 1, low);
      image.rect(x, y + row + 1, Math.floor(width * 0.65), 1, light);
      image.rect(x + 4 + (row * 11) % Math.max(1, width - 9), y + row + 3, 3, 1, low);
    }
    return;
  }
  for (let column = 0; column < width; column += 4) {
    image.rect(x + column, y, 1, height, dark);
    image.rect(x + column + 1, y, 1, height - 1, light);
  }
}

function windowFrame(image, x, y, width, height, palette, lit = false) {
  const { dark, low, light, sun, glass, gleam } = palette;
  image.rect(x, y, width, height, dark);
  image.rect(x + 1, y + 1, width - 2, height - 2, sun);
  image.rect(x + 2, y + 2, width - 4, height - 4, lit ? '#b8794c' : glass);
  image.poly([[x + 2, y + 2], [x + width - 2, y + 2], [x + 2, y + Math.min(9, height - 2)]], lit ? gleam : '#796360');
  image.rect(x + Math.floor(width / 2), y + 1, 1, height - 2, low);
  image.rect(x + 1, y + Math.floor(height / 2), width - 2, 1, low);
  image.rect(x - 1, y + height - 1, width + 2, 2, dark);
  image.rect(x - 1, y + height - 1, width + 2, 1, light);
}

function balcony(image, left, top, width, height) {
  image.rect(left, top, width, height, '#734436');
  image.rect(left, top + 1, width, 1, '#cc884f');
  image.rect(left, top + height - 2, width, 2, '#4a3031');
  for (let index = 3; index < width; index += 6) {
    image.rect(left + index, top + 3, 3, height - 6, '#3b2b34');
    image.rect(left + index, top + 3, 1, height - 6, '#9b6349');
  }
}

function post(image, x, y, width, height, palette) {
  image.rect(x, y, width, height, palette.dark);
  image.rect(x + 1, y, width - 2, height - 1, palette.shade);
  image.rect(x + 1, y, 1, height - 1, palette.light);
}

function saloon() {
  const image = new PixelImage(106, 107);
  const p = townPalette;
  image.poly([[83, 9], [95, 20], [97, 70], [103, 94], [76, 103], [76, 17]], p.dark);
  boards(image, 81, 30, 14, 64, { ...p, wood: '#82523e', low: '#603a37', light: '#9e6143' });
  image.poly([[13, 18], [13, 12], [25, 12], [25, 7], [39, 7], [39, 3], [68, 3], [68, 7], [81, 7], [81, 12], [90, 12], [90, 19]], p.dark);
  image.poly([[16, 17], [16, 14], [27, 14], [27, 10], [42, 10], [42, 6], [66, 6], [66, 10], [78, 10], [78, 14], [87, 14], [87, 17]], p.trimLight);
  image.rect(41, 5, 26, 1, '#ed9f58');
  image.rect(12, 18, 79, 75, p.dark);
  boards(image, 14, 20, 74, 72, p);
  post(image, 13, 20, 4, 69, p);
  post(image, 84, 20, 5, 69, p);
  image.rect(17, 21, 66, 18, p.trim);
  image.rect(19, 22, 62, 15, '#af553e');
  image.rect(19, 22, 62, 1, '#e18d52');
  image.rect(19, 35, 62, 2, '#814638');
  letterSign(image, 'SALOON', 28, 25, '#f8d18e', 2);
  image.rect(21, 28, 3, 3, '#e79554');
  image.rect(76, 28, 3, 3, '#e79554');
  for (const x of [22, 44, 66]) windowFrame(image, x, 44, 12, 14, p, x !== 44);
  balcony(image, 10, 57, 82, 10);
  image.poly([[10, 63], [91, 63], [101, 72], [3, 72]], p.dark);
  image.poly([[12, 64], [90, 64], [97, 70], [8, 70]], '#a8583e');
  for (let x = 11; x < 95; x += 9) image.rect(x, 68, 6, 1, '#df8a52');
  image.rect(12, 73, 79, 24, '#603c38');
  boards(image, 12, 74, 79, 24, { ...p, wood: '#89553f', low: '#75463b', light: '#986649' });
  post(image, 8, 71, 5, 29, p);
  post(image, 84, 71, 5, 29, p);
  post(image, 27, 71, 4, 27, p);
  post(image, 68, 71, 4, 27, p);
  for (const x of [15, 74]) windowFrame(image, x, 77, 8, 13, p, true);
  image.rect(38, 74, 25, 26, p.dark);
  image.rect(41, 74, 19, 2, '#d89a60');
  image.rect(41, 76, 19, 23, '#452c36');
  image.rect(41, 80, 8, 14, '#b17145');
  image.rect(52, 80, 8, 14, '#9e573c');
  image.rect(42, 81, 6, 1, '#e4a764');
  image.rect(53, 81, 6, 1, '#c38956');
  image.rect(47, 86, 1, 1, '#f1c178');
  image.rect(53, 86, 1, 1, '#f1c178');
  image.rect(42, 91, 5, 1, '#774338');
  image.rect(54, 91, 5, 1, '#6b3d34');
  image.poly([[6, 97], [89, 97], [96, 101], [91, 103], [1, 103]], p.dark);
  image.rect(7, 97, 82, 2, '#bf7a49');
  image.rect(4, 100, 88, 1, '#8d503b');
  image.rect(37, 102, 26, 2, '#a56343');
  image.rect(35, 104, 30, 1, '#61373a');
  drawBarrel(image, 91, 90, 12, 13);
  return image;
}

function sheriffOffice(label = 'SHERIFF') {
  const image = new PixelImage(82, 76);
  const p = label === 'SHERIFF'
    ? { ...townPalette, wood: '#c09462', low: '#a0724c', light: '#deb37a', shade: '#86523d' }
    : { ...townPalette, wood: '#b58662', low: '#8e654e', light: '#cfa079', shade: '#745444' };
  image.poly([[60, 14], [76, 28], [76, 65], [64, 69], [48, 50]], '#6d4541');
  boards(image, 61, 29, 14, 35, { ...p, wood: '#926749', low: '#784c3e', light: '#a87c54' });
  image.poly([[3, 25], [11, 13], [19, 13], [19, 8], [28, 8], [28, 5], [50, 5], [50, 8], [58, 8], [58, 13], [63, 13], [68, 25]], p.dark);
  image.poly([[6, 23], [13, 15], [21, 15], [21, 10], [30, 10], [30, 7], [49, 7], [49, 10], [56, 10], [56, 15], [61, 15], [65, 23]], '#a96548');
  image.rect(10, 23, 56, 45, p.dark);
  boards(image, 12, 24, 52, 42, p);
  image.rect(14, 25, 48, 9, '#65483b');
  letterSign(image, label, 38 - Math.floor((label.length * 4 - 1) / 2), 27, '#f7d496', 1);
  image.rect(18, 28, 2, 2, '#d78e4e');
  image.rect(56, 28, 2, 2, '#d78e4e');
  windowFrame(image, 16, 39, 10, 13, p, true);
  windowFrame(image, 49, 39, 10, 13, p, false);
  image.rect(31, 39, 14, 27, p.dark);
  boards(image, 33, 41, 10, 24, { ...p, dark: '#6e483a', wood: '#945e42', light: '#c88450' }, 'vertical');
  image.rect(34, 42, 7, 8, '#514346');
  image.rect(35, 42, 6, 2, '#7f665c');
  image.rect(40, 55, 2, 2, '#edb776');
  image.rect(5, 66, 62, 3, p.dark);
  image.rect(8, 65, 60, 2, '#ac7550');
  image.rect(27, 69, 21, 2, '#8c5e4c');
  image.rect(27, 69, 21, 1, '#cf9660');
  image.rect(19, 54, 7, 9, '#673c37');
  image.rect(20, 55, 5, 7, '#ddbb7f');
  image.rect(21, 57, 3, 1, '#946847');
  image.rect(21, 59, 3, 1, '#946847');
  return image;
}

function bank() {
  const image = new PixelImage(75, 79);
  const p = { ...townPalette, wood: '#bc845b', low: '#87533f', light: '#cf9a6d', shade: '#78564b' };
  image.poly([[56, 12], [68, 24], [68, 67], [61, 71], [51, 56]], '#644544');
  boards(image, 59, 23, 8, 43, { ...p, wood: '#8b5c47', low: '#74483f', light: '#a27456' });
  image.poly([[5, 21], [8, 13], [15, 13], [15, 9], [55, 9], [55, 14], [60, 14], [62, 23], [61, 69], [6, 69]], p.dark);
  image.rect(10, 17, 47, 49, p.wood);
  image.rect(17, 11, 37, 2, '#e8af79');
  image.rect(10, 14, 46, 4, '#d19b6a');
  for (let y = 33; y < 65; y += 5) {
    image.rect(10, y, 48, 1, p.low);
    for (let x = 11 + (y % 2) * 4; x < 56; x += 8) image.rect(x, y + 1, 1, 4, p.low);
  }
  image.rect(13, 20, 42, 11, '#6d453e');
  image.rect(14, 21, 40, 1, '#a27055');
  letterSign(image, 'BANK', 27, 23, '#f4d197', 1);
  for (const x of [12, 44]) windowFrame(image, x, 38, 11, 16, p, false);
  image.rect(26, 38, 15, 28, p.dark);
  image.rect(28, 40, 11, 24, '#704e45');
  image.rect(30, 42, 7, 11, '#4f4149');
  image.rect(30, 42, 7, 2, '#786565');
  image.rect(33, 42, 1, 11, '#a38773');
  image.rect(29, 58, 2, 2, '#d0a464');
  image.rect(6, 65, 56, 2, '#c18764');
  image.rect(4, 67, 62, 3, '#714d44');
  image.rect(8, 68, 57, 1, '#ad7556');
  return image;
}

function cactus(width, height) {
  const image = new PixelImage(width, height);
  const mid = Math.floor(width / 2);
  const p = { outline: '#464747', middle: '#6e7752', light: '#9d9c61', shadow: '#555e4c' };
  image.rect(mid - 3, 2, 7, height - 2, p.outline);
  image.rect(mid - 2, 0, 5, 2, p.outline);
  image.rect(mid - 2, 1, 4, height - 2, p.middle);
  image.rect(mid - 1, 2, 1, height - 4, p.light);
  image.rect(mid + 2, 6, 1, height - 8, p.shadow);
  for (const [center, sideY] of [[3, Math.floor(height * 0.37)], [width - 4, Math.floor(height * 0.2)]]) {
    const left = Math.min(center, mid);
    const w = Math.abs(center - mid) + 1;
    image.rect(center - 2, sideY + 1, 5, 10, p.outline);
    image.rect(center - 1, sideY, 3, 2, p.outline);
    image.rect(left, sideY + 7, w, 5, p.outline);
    image.rect(center - 1, sideY + 1, 2, 9, p.middle);
    image.rect(left, sideY + 8, w, 2, p.middle);
    image.rect(center - 1, sideY + 3, 1, 3, p.light);
  }
  return image;
}

function fence(width) {
  const image = new PixelImage(width, 16);
  for (const y of [5, 10]) {
    image.rect(0, y, width, 3, '#654033');
    image.rect(0, y, width, 1, '#af744e');
  }
  for (let x = 2; x < width - 2; x += 13) {
    image.rect(x, 2, 3, 13, '#654033');
    image.rect(x + 1, 0, 1, 14, '#a56c4a');
  }
  return image;
}

const westernAssets = {
  saloon: saloon(), sheriff: sheriffOffice(), hotel: sheriffOffice('HOTEL'), bank: bank(),
  cactus: cactus(17, 29), 'cactus-small': cactus(12, 19), fence: fence(50)
};
for (const [name, sprite] of Object.entries(westernAssets)) save(sprite, 'environment', name);

const hangingSign = new PixelImage(18, 23);
hangingSign.rect(3, 1, 12, 1, '#774a3d');
hangingSign.rect(3, 2, 1, 8, '#795641');
hangingSign.rect(14, 2, 1, 8, '#795641');
hangingSign.poly([[2, 9], [15, 9], [17, 11], [17, 19], [15, 21], [2, 21], [0, 19], [0, 11]], '#553635');
hangingSign.rect(2, 11, 13, 8, '#a6624c');
hangingSign.rect(3, 11, 11, 1, '#d89257');
hangingSign.rect(7, 12, 3, 4, '#ffd383');
hangingSign.rect(6, 14, 5, 1, '#f6a75c');
hangingSign.rect(5, 17, 7, 1, '#633836');
save(hangingSign, 'environment', 'saloon-sign');

const cloud = new PixelImage(56, 12);
cloud.poly([[0, 7], [10, 7], [10, 5], [18, 5], [18, 3], [25, 3], [25, 1], [37, 1], [37, 3], [43, 3], [43, 5], [50, 5], [50, 7], [55, 7], [55, 9], [40, 9], [40, 11], [20, 11], [20, 9], [0, 9]], '#ffcf9a');
cloud.rect(12, 6, 35, 1, '#ffdda6');
cloud.rect(26, 3, 10, 1, '#ffe0a4');
cloud.rect(13, 9, 23, 1, '#f6ae80');
save(cloud, 'environment', 'cloud');

function sunset() {
  const image = new PixelImage(400, 164);
  const stripes = [
    [0, 8, '#cb796d'], [8, 10, '#d48773'], [18, 12, '#df9276'], [30, 13, '#eba27d'],
    [43, 13, '#f3b281'], [56, 16, '#f9bd87'], [72, 21, '#fbc98e'], [93, 25, '#fdd599']
  ];
  for (const [y, height, color] of stripes) image.rect(0, y, 400, height, color);
  image.ellipse(264, 55, 38, 37, '#fbd195');
  image.ellipse(264, 54, 31, 31, '#fce1a7');
  image.ellipse(264, 54, 28, 28, '#ffeab4');
  for (const [x, y, w] of [[236, 61, 35], [225, 68, 53], [260, 73, 32], [228, 78, 30]]) {
    image.rect(x, y, w, 1, '#ffe2a6');
  }
  for (const [x, y, w] of [[15, 27, 44], [35, 24, 25], [171, 17, 42], [320, 29, 42], [349, 25, 15], [63, 50, 38]]) {
    image.rect(x, y, w, 2, '#f6b98b');
    image.rect(x + 5, y + 2, Math.floor(w * 0.66), 1, '#f5a87d');
  }
  image.poly([[0, 91], [18, 78], [31, 71], [39, 63], [66, 61], [76, 68], [94, 70], [107, 83], [124, 85], [144, 97], [160, 93], [173, 81], [184, 78], [198, 66], [211, 64], [220, 70], [236, 72], [245, 85], [268, 90], [286, 92], [299, 80], [314, 76], [338, 60], [361, 57], [372, 64], [395, 72], [400, 77], [400, 119], [0, 119]], '#d98b71');
  image.poly([[0, 104], [23, 93], [42, 90], [59, 78], [74, 75], [85, 68], [105, 66], [114, 75], [137, 86], [148, 95], [181, 99], [199, 104], [222, 97], [242, 95], [260, 89], [281, 86], [296, 88], [324, 83], [343, 72], [360, 74], [379, 87], [400, 94], [400, 118], [0, 118]], '#bd715e');
  image.poly([[18, 98], [42, 90], [59, 78], [74, 75], [85, 68], [105, 66], [99, 71], [87, 75], [81, 80], [64, 83], [65, 87], [52, 89], [47, 94], [34, 95], [39, 97]], '#d48b70');
  image.poly([[337, 78], [343, 72], [360, 74], [368, 80], [355, 79], [350, 81], [328, 85], [335, 81]], '#d48b70');
  image.poly([[0, 101], [22, 105], [46, 102], [80, 109], [103, 105], [121, 102], [155, 105], [185, 103], [217, 108], [259, 102], [280, 107], [303, 102], [342, 108], [378, 102], [400, 104], [400, 120], [0, 120]], '#a96151');
  return image;
}

function ground(image) {
  image.rect(0, 112, 400, 52, '#c38153');
  image.poly([[0, 114], [42, 112], [84, 114], [133, 112], [199, 115], [237, 111], [289, 114], [329, 111], [395, 114], [400, 115], [400, 126], [369, 128], [334, 126], [285, 130], [249, 129], [201, 130], [157, 126], [113, 128], [64, 127], [22, 130], [0, 129]], '#d89a63');
  image.poly([[0, 131], [50, 130], [107, 132], [165, 131], [227, 133], [279, 131], [332, 133], [375, 130], [400, 130], [400, 142], [364, 144], [289, 142], [235, 143], [174, 141], [102, 143], [0, 142]], '#b77751');
  image.poly([[0, 140], [55, 142], [127, 138], [186, 142], [248, 141], [311, 142], [368, 140], [400, 141], [400, 153], [367, 156], [306, 153], [245, 157], [187, 154], [112, 156], [58, 155], [0, 157]], '#d09059');
  image.poly([[0, 154], [42, 151], [91, 155], [131, 154], [175, 158], [223, 155], [263, 157], [311, 153], [363, 155], [400, 149], [400, 164], [0, 164]], '#ad6c48');

  const random = seededRandom(6129);
  for (let index = 0; index < 150; index++) {
    const x = Math.floor(random() * 400);
    const y = Math.floor(random() * 47) + 115;
    const distant = y < 128;
    const width = Math.floor(random() * (distant ? 4 : 10)) + 1;
    image.rect(x, y, width, 1, y < 148 ? '#e4a76b' : '#cb8654');
    if (index % 3 === 1) image.rect(x + 1, y + 1, Math.max(1, width - 2), 1, y < 148 ? '#bd7851' : '#995d46');
  }
  for (const [x, y] of [[1, 150], [13, 162], [32, 146], [67, 156], [158, 154], [214, 160], [272, 147], [349, 153], [389, 145]]) {
    image.poly([[x, y], [x + 4, y - 2], [x + 6, y - 1], [x + 8, y - 1], [x + 10, y + 1], [x + 4, y + 2]], '#925c47');
    image.rect(x + 3, y - 1, 4, 1, '#e0a56b');
  }
}

const town = sunset();
save(town, 'backgrounds', 'desert-sunset');
ground(town);
save(town, 'backgrounds', 'desert-landscape');
town.ellipse(70, 119, 52, 6, '#a96248');
town.ellipse(137, 114, 31, 4, '#ad6b51');
town.ellipse(306, 121, 61, 6, '#a86249');
town.ellipse(365, 116, 35, 4, '#aa684e');
town.blit(westernAssets.fence, 139, 101);
town.blit(westernAssets.fence, 182, 102);
town.blit(westernAssets.fence, 368, 106);
town.blit(westernAssets.bank, 97, 43);
town.blit(westernAssets.sheriff, 29, 50);
town.blit(westernAssets.hotel, 193, 57);
town.blit(westernAssets.saloon, 265, 20);
town.rect(352, 75, 21, 2, '#633e37');
town.rect(352, 74, 21, 1, '#a26348');
town.rect(365, 75, 2, 3, '#65413b');
for (const [x, y] of [[13, 104], [165, 108], [224, 106], [377, 105]]) {
  town.ellipse(x + 6, y + 18, 8, 2, '#a2684c');
  town.blit(westernAssets['cactus-small'], x, y);
}
town.ellipse(31, 146, 14, 3, '#9b5c47');
town.blit(westernAssets.cactus, 22, 118);
town.ellipse(386, 146, 18, 4, '#905741');
town.blit(westernAssets.cactus, 381, 117);
drawBarrel(town, 3, 126, 13, 13);
drawBarrel(town, 377, 148, 13, 15);
save(town, 'backgrounds', 'town');

console.log(`Generated ${Object.keys(variants).length} cowboy variants, ${Object.keys(items).length} items, and the original Western town.`);
