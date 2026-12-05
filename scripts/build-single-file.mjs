/**
 * Empacota a aplicação completa em um único arquivo HTML autossuficiente
 * (standalone/confraternizacao-suti.html) pronto para uso offline, intranet ou HtmlService.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const htmlTemplate = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const cssContent = fs.readFileSync(path.join(rootDir, 'src/css/styles.css'), 'utf8');

const moduleOrder = [
  'src/js/constants.js',
  'src/js/pix.js',
  'src/js/business.js',
  'src/js/qr.js',
  'src/js/csv.js',
  'src/js/storage.js',
  'src/js/app.js',
];

function stripModuleSyntax(code) {
  return code
    // Remove imports entre módulos internos (single-line e multi-line)
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    // Remove palavra-chave export mantendo declarações
    .replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');
}

const bundledJs = [
  '(() => {',
  '  "use strict";',
  ...moduleOrder.map((relPath) => {
    const raw = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
    return `\n// === ${relPath} ===\n${stripModuleSyntax(raw)}`;
  }),
  '})();',
].join('\n');

const singleHtml = htmlTemplate
  .replace(
    /<link\s+rel="stylesheet"\s+href="\.\/src\/css\/styles\.css"\s*\/>/,
    `<style>\n${cssContent}\n</style>`
  )
  .replace(
    /<script\s+type="module"\s+src="\.\/src\/js\/app\.js"><\/script>/,
    `<script>\n${bundledJs}\n</script>`
  );

const outDir = path.join(rootDir, 'standalone');
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, 'confraternizacao-suti.html');
fs.writeFileSync(outPath, singleHtml, 'utf8');

console.log(`Arquivo único gerado com sucesso: ${outPath} (${(singleHtml.length / 1024).toFixed(1)} KB)`);
