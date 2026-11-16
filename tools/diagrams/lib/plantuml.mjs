import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { CACHE_DIR, finalizeSvg, readText, sha256File } from './common.mjs';

/**
 * Pinned PlantUML build. The Java 8 compatible jar is used so the generator works on any
 * JRE >= 8. The jar is downloaded once into tools/diagrams/.cache (git-ignored) and its SHA-256
 * is verified on every run.
 */
export const PLANTUML = {
  version: '1.2026.10',
  asset: 'plantuml-java8-1.2026.10.jar',
  url: 'https://github.com/plantuml/plantuml/releases/download/v1.2026.10/plantuml-java8-1.2026.10.jar',
  sha256: 'd7c8425efa08a51dc6ff0624cb6eb61b5aa4dcb7243d2a9a52559fe02f85e8c3',
};

function download(url, destination, redirects = 5) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'user-agent': 'ibanking-diagram-tooling' } }, (response) => {
        if (
          [301, 302, 303, 307, 308].includes(response.statusCode ?? 0) &&
          response.headers.location
        ) {
          response.resume();
          if (redirects <= 0) return reject(new Error('Too many redirects'));
          return resolve(download(response.headers.location, destination, redirects - 1));
        }
        if (response.statusCode !== 200) {
          response.resume();
          return reject(new Error(`Download failed: HTTP ${response.statusCode}`));
        }
        const file = fs.createWriteStream(destination);
        response.pipe(file);
        file.on('finish', () => file.close(resolve));
        file.on('error', reject);
      })
      .on('error', reject);
  });
}

export async function ensurePlantUmlJar() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const jar = path.join(CACHE_DIR, PLANTUML.asset);
  if (!fs.existsSync(jar) || sha256File(jar) !== PLANTUML.sha256) {
    process.stdout.write(`Downloading ${PLANTUML.asset} ...\n`);
    await download(PLANTUML.url, jar);
    const actual = sha256File(jar);
    if (actual !== PLANTUML.sha256) {
      fs.rmSync(jar, { force: true });
      throw new Error(`PlantUML jar checksum mismatch: expected ${PLANTUML.sha256}, got ${actual}`);
    }
  }
  return jar;
}

export function resolveGraphvizDot() {
  if (process.env.GRAPHVIZ_DOT && fs.existsSync(process.env.GRAPHVIZ_DOT)) {
    return process.env.GRAPHVIZ_DOT;
  }
  const lookup = process.platform === 'win32' ? 'where.exe' : 'which';
  const probe = spawnSync(lookup, ['dot'], { encoding: 'utf8' });
  const first = probe.stdout?.split(/\r?\n/).find(Boolean);
  if (probe.status === 0 && first) return first.trim();
  throw new Error('Graphviz `dot` not found. Install Graphviz or set GRAPHVIZ_DOT.');
}

export function graphvizVersion() {
  const dot = resolveGraphvizDot();
  const result = spawnSync(dot, ['-V'], { encoding: 'utf8' });
  return /version\s+([\d.]+)/.exec(`${result.stderr}${result.stdout}`)?.[1] ?? 'unknown';
}

/** @param {{ id: string, file: string }[]} jobs */
export async function renderPlantUml(jobs) {
  const jar = await ensurePlantUmlJar();
  const dot = resolveGraphvizDot();
  const results = new Map();
  for (const job of jobs) {
    const svg = execFileSync(
      'java',
      [
        '-Djava.awt.headless=true',
        '-jar',
        jar,
        '-tsvg',
        '-pipe',
        '-charset',
        'UTF-8',
        '-nometadata',
      ],
      {
        input: readText(job.file),
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GRAPHVIZ_DOT: dot },
      },
    );
    if (!svg.includes('<svg')) throw new Error(`PlantUML produced no SVG for ${job.id}`);
    results.set(job.id, finalizeSvg(svg, job.id));
  }
  return results;
}
