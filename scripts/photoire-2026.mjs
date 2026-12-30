// /2026/ のアニメーションで使う写真シートを、microCMSの写真から作る
//   astro build のたびに作り直し、astro dev では無いときだけ作る
import { mkdir, writeFile, access, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import sharp from 'sharp';

const COLS = 20, ROWS = 19, MAX = 365; // index.html の並びと同じにする
const SHEETS = [['photos.webp', 256], ['photos-s.webp', 200]]; // PC用とスマホ用。数字は1枚の大きさ（px）
const DAY = 86400000;

async function get(url, init) {
  for (let n = 1; ; n++) {
    try {
      const r = await fetch(url, init);
      if (r.ok) return r;
      throw Object.assign(new Error(`HTTP ${r.status}: ${url.split('?')[0]}`), { stop: r.status >= 400 && r.status < 500 && r.status !== 429 });
    } catch (e) {
      if (n >= 4 || e.stop) throw e;
      await new Promise((ok) => setTimeout(ok, 500 * 2 ** n));
    }
  }
}

// 記事の中から、最初に見つかった画像のURLを返す
function findImage(v) {
  if (!v || typeof v !== 'object') return null;
  if (typeof v.url === 'string' && /^https:\/\/images\.microcms-assets\.io\//.test(v.url)) return v.url.split('?')[0];
  for (const x of Object.values(v)) { const u = findImage(x); if (u) return u; }
  return null;
}

async function listPhotos({ serviceDomain, apiKey, endpoint, imageField, orders }) {
  const out = [];
  for (let offset = 0, total = 1; offset < total; offset += 100) {
    const q = new URLSearchParams({ limit: '100', offset: String(offset), ...(orders && { orders }) });
    const j = await (await get(`https://${serviceDomain}.microcms.io/api/v1/${endpoint}?${q}`, { headers: { 'X-MICROCMS-API-KEY': apiKey } })).json();
    total = j.totalCount;
    for (const c of j.contents) { const u = findImage(imageField ? { x: c[imageField] } : c); if (u) out.push(u); }
  }
  return out;
}

// 20260925.png のようなファイル名から日付を読む。読めなければ null
function dateOf(url) {
  const m = decodeURIComponent(url.split('/').pop()).match(/^(\d{4})(\d{2})(\d{2})(?!\d)/);
  if (!m) return null;
  const t = Date.UTC(+m[1], m[2] - 1, +m[3]), d = new Date(t);
  return d.getUTCMonth() === m[2] - 1 && d.getUTCDate() === +m[3] ? t : null;
}

// 古い順に並べ、その年の写真だけを取り出して、1月1日を0とする日の番号を付ける
export function pick(urls, year) {
  const dated = urls.map(dateOf).filter((t) => t !== null);
  const up = dated.filter((t, i) => i && t > dated[i - 1]).length, down = dated.filter((t, i) => i && t < dated[i - 1]).length;
  const start = Date.UTC(year, 0, 1), photos = [], notes = [];
  let prev = null;
  for (const url of down > up ? [...urls].reverse() : urls) {
    let t = dateOf(url);
    if (t === null) { t = prev === null ? start : prev + DAY; notes.push(`${decodeURIComponent(url.split('/').pop())} は、並び順から ${new Date(t).toISOString().slice(0, 10)} の写真として扱いました`); }
    prev = t;
    const day = Math.round((t - start) / DAY);
    if (day >= 0 && day < MAX) photos.push({ url, day });
  }
  photos.sort((a, b) => a.day - b.day);
  const uniq = photos.filter((p, i) => { const same = i && p.day === photos[i - 1].day; if (same) notes.push(`${p.day + 1}日目の写真が2枚以上あるため、1枚だけ使いました`); return !same; });
  return { photos: uniq, notes };
}

export async function generate(opt, outDir, log = console) {
  const env = { serviceDomain: 'MICROCMS_SERVICE_DOMAIN', apiKey: 'MICROCMS_API_KEY', ...opt.env }; // 環境変数の名前
  const o = { year: 2026, ...opt, serviceDomain: process.env[env.serviceDomain], apiKey: process.env[env.apiKey] };
  for (const k of ['serviceDomain', 'apiKey', 'endpoint']) if (!o[k]) throw new Error(`[photoire-2026] ${k === 'endpoint' ? 'endpoint' : `環境変数 ${env[k]}`} が設定されていません`);
  const { photos, notes } = pick(await listPhotos(o), o.year);
  if (!photos.length) throw new Error(`[photoire-2026] ${o.year}年の写真が見つかりませんでした`);
  for (const n of notes) log.warn(n);

  const big = SHEETS[0][1], tiles = new Array(photos.length);
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < photos.length) {
      const i = next++;
      const src = Buffer.from(await (await get(`${photos[i].url}?w=512&h=512&fit=max&fm=webp&q=90`)).arrayBuffer());
      tiles[i] = await sharp(src).resize(big, big, { fit: 'contain', background: '#fff' }).flatten({ background: '#fff' }).removeAlpha().raw().toBuffer();
    }
  }));
  const sheet = await sharp({ create: { width: COLS * big, height: ROWS * big, channels: 3, background: '#fff' } })
    .composite(tiles.map((input, i) => ({ input, raw: { width: big, height: big, channels: 3 }, left: (i % COLS) * big, top: Math.floor(i / COLS) * big })))
    .removeAlpha().raw().toBuffer();
  await mkdir(outDir, { recursive: true });
  for (const [name, size] of SHEETS)
    await sharp(sheet, { raw: { width: COLS * big, height: ROWS * big, channels: 3 } }).resize(COLS * size, ROWS * size).webp({ quality: 80 }).toFile(join(outDir, name));

  const base = 'https://images.microcms-assets.io/', img = photos.map((p) => p.url.slice(base.length));
  const v = createHash('sha1').update(JSON.stringify([img, SHEETS])).digest('hex').slice(0, 10);
  // 読み込みの％表示に使う、各ファイルの容量（バイト）
  const size = {};
  for (const f of [...SHEETS.map(([name]) => name), 'camera.glb', 'js/three.min.js', 'js/GLTFLoader.js']) size[f] = (await stat(join(outDir, f))).size;
  await writeFile(join(outDir, 'photos.json'), JSON.stringify({ year: o.year, n: photos.length, v, size, base, day: photos.map((p) => p.day), img }));
  log.info(`${photos.length}枚の写真シートを作りました`);
  return photos.length;
}

export default function photoire2026(opt = {}) {
  return {
    name: 'photoire-2026',
    hooks: {
      'astro:config:setup': async ({ command, config, logger }) => {
        if (command !== 'build' && command !== 'dev') return;
        const { fileURLToPath } = await import('node:url');
        const outDir = join(fileURLToPath(config.publicDir), '2026');
        if (command === 'dev' && (await access(join(outDir, 'photos.json')).then(() => true, () => false))) return;
        try { process.loadEnvFile(join(fileURLToPath(config.root), '.env')); } catch {}
        await generate(opt, outDir, logger);
      },
      // astro dev は public 内のフォルダを開けないため、/2026 と /2026/ を index.html に読み替える（公開サイトには影響しない）
      'astro:server:setup': ({ server }) => {
        server.middlewares.use((req, _res, next) => {
          req.url = req.url?.replace(/^\/2026\/?(?=\?|$)/, '/2026/index.html');
          next();
        });
      },
    },
  };
}
