// Token Radar's entry: one snapshot in, one ranked radar out.
//
// The program reads the sealed snapshot (/input/snapshot.json, or --input <file|dir>), fits the value
// model on the snapshot's own live-token protocols (lib/fit.ts), derives every row's farm plan from
// the protocol's own record (lib/plan.ts), and writes the ranked board to /output/board.json plus the
// dashboard's dataset to /output/data.js. It copies the repository's dashboard/ and screenshots/ into
// /output and writes /output/dossier.json last, with the vendored make.fun library. Outside the
// grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node --experimental-strip-types main.ts --input snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the dossier's text cap shapes its bytes, the rest refuse an entry. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const MIN_SCREENSHOTS = 3;

/** One flag out of the arguments: `--name value` or `--name=value`, else the fallback. */
function flag(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

function fail(message: string): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(1);
}

// --- the snapshot -----------------------------------------------------------

const inputArg = flag('input', '/input');
const snapshotFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(snapshotFile)) {
  fail(`no snapshot at ${snapshotFile}: pass --input <snapshot.json|directory> or mount the sealed /input`);
}
const out = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(snapshotFile, 'utf8'));

// --- the radar: fit the value model, score every rankable protocol, check the board ----------

const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`);

const watchlistCovered = snapshot.watchlist.filter((slug) => board.some((row) => row.slug === slug)).length;
const categories = new Set(board.map((row) => row.category ?? 'Other')).size;

// --- the output tree ----------------------------------------------------------

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/** Copy one directory's plain files into `to`, dot names skipped, and list what landed. */
function copyPlain(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyPlain(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyPlain(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < MIN_SCREENSHOTS) {
  fail(`screenshots/ holds ${shots.length}: hand in ${MIN_SCREENSHOTS}, the board, a detail view and a filtered view`);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: DASHBOARD_CAPS }),
);

// --- what the run did ----------------------------------------------------------

const kept = radar.fit.kept;
const keptTerms = ['tvl', 'growth', 'category', 'age'].filter((t) => kept[t as keyof typeof kept]);
process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols read, ${radar.watchlist_size} on the watchlist (${watchlistCovered} covered), ` +
    `${board.length} rows scored in ${categories} categories\n`,
);
process.stdout.write(
  `token radar: fit on ${radar.fit.lessons} market-priced protocols, kept terms: ${keptTerms.join(', ')} ` +
    `(held-out RMSE ${Object.values(radar.fit.rmse).filter((v) => Number.isFinite(v)).map((v) => v.toFixed(2)).join(' / ')} log points)\n`,
);
process.stdout.write(
  `token radar: wrote board.json, data.js, dashboard/, screenshots/ (${shots.length}) and dossier.json in ${out}\n`,
);
