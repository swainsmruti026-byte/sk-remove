#!/usr/bin/env node
/**
 * Production build for SK Remove.
 * The frontend is plain HTML/CSS/JS (no bundler), so the build:
 *   1. checks the syntax of every server and browser module,
 *   2. copies the frontend and server into dist/,
 *   3. checks that every file the page needs is present.
 * Run the result with: npm run start:prod  (or: NODE_ENV=production node dist/server/index.js)
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

const listFiles = (dir, exts) => {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, exts));
    else if (exts.includes(path.extname(entry.name))) out.push(full);
  }
  return out;
};

const check = (file) => {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    console.error(`Syntax check failed: ${path.relative(root, file)}`);
    console.error(err.stderr?.toString() || err.message);
    process.exit(1);
  }
};

console.log('SK Remove build');
console.log('- Checking syntax...');
const serverFiles = listFiles(path.join(root, 'server'), ['.js']);
const publicFiles = listFiles(path.join(root, 'public'), ['.js']);
for (const file of [...serverFiles, ...publicFiles]) check(file);
console.log(`  ${serverFiles.length + publicFiles.length} JavaScript files OK`);

const required = ['public/index.html', 'public/css/app.css', 'public/js/app.js', 'server/index.js', 'package.json', '.env.example'];
for (const rel of required) {
  if (!fs.existsSync(path.join(root, rel))) {
    console.error(`Missing required file: ${rel}`);
    process.exit(1);
  }
}

console.log('- Copying to dist/...');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
fs.cpSync(path.join(root, 'public'), path.join(dist, 'public'), { recursive: true });
fs.cpSync(path.join(root, 'server'), path.join(dist, 'server'), { recursive: true });
fs.copyFileSync(path.join(root, 'package.json'), path.join(dist, 'package.json'));
fs.copyFileSync(path.join(root, '.env.example'), path.join(dist, '.env.example'));
if (fs.existsSync(path.join(root, 'README.md'))) fs.copyFileSync(path.join(root, 'README.md'), path.join(dist, 'README.md'));

console.log('Build complete -> dist/');
console.log('Run from the project root with: npm run start:prod');
console.log('Or deploy dist/ on its own: cd dist && npm install --omit=dev && npm start');
