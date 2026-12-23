/**
 * Lightweight zero-juice MathJax SVG plugin for VitePress markdown-it.
 * Uses `mathjax-full` directly (no `juice` / `cheerio` / `domutils` / `parse5` chain)
 * and relies on static `mjx-container[jax="SVG"]` rules in `docs/.vitepress/theme/custom.css`.
 */
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);

function isValidDelim(state, pos) {
  const max = state.posMax;
  const prevChar = pos > 0 ? state.src.charCodeAt(pos - 1) : -1;
  const nextChar = pos + 1 <= max ? state.src.charCodeAt(pos + 1) : -1;
  const canClose = !(prevChar === 0x20 || prevChar === 0x09 || (nextChar >= 0x30 && nextChar <= 0x39));
  const canOpen = !(nextChar === 0x20 || nextChar === 0x09);
  return { canOpen, canClose };
}

function findClosingInlineDollar(src, start) {
  let match = start;
  while ((match = src.indexOf('$', match)) !== -1) {
    let pos = match - 1;
    while (src[pos] === '\\') pos -= 1;
    if ((match - pos) % 2 === 1) return match;
    match += 1;
  }
  return -1;
}

function mathInline(state, silent) {
  if (state.src[state.pos] !== '$') return false;
  const open = isValidDelim(state, state.pos);
  if (!open.canOpen) {
    if (!silent) state.pending += '$';
    state.pos += 1;
    return true;
  }
  const start = state.pos + 1;
  const match = findClosingInlineDollar(state.src, start);
  if (match === -1) {
    if (!silent) state.pending += '$';
    state.pos = start;
    return true;
  }
  if (match === start) {
    if (!silent) state.pending += '$$';
    state.pos = start + 1;
    return true;
  }
  if (!isValidDelim(state, match).canClose) {
    if (!silent) state.pending += '$';
    state.pos = start;
    return true;
  }
  if (!silent) {
    const token = state.push('math_inline', 'math', 0);
    token.markup = '$';
    token.content = state.src.slice(start, match);
  }
  state.pos = match + 1;
  return true;
}

function mathBlock(state, start, end, silent) {
  let pos = state.bMarks[start] + state.tShift[start];
  let max = state.eMarks[start];
  if (pos + 2 > max || state.src.slice(pos, pos + 2) !== '$$') return false;
  pos += 2;
  let firstLine = state.src.slice(pos, max);
  if (silent) return true;

  let found = false;
  let lastLine = '';
  if (firstLine.trim().endsWith('$$')) {
    firstLine = firstLine.trim().slice(0, -2);
    found = true;
  }
  let next = start;
  while (!found) {
    next += 1;
    if (next >= end) break;
    pos = state.bMarks[next] + state.tShift[next];
    max = state.eMarks[next];
    if (pos < max && state.tShift[next] < state.blkIndent) break;
    if (state.src.slice(pos, max).trim().endsWith('$$')) {
      const lastPos = state.src.slice(0, max).lastIndexOf('$$');
      lastLine = state.src.slice(pos, lastPos);
      found = true;
    }
  }
  state.line = next + 1;
  const token = state.push('math_block', 'math', 0);
  token.block = true;
  token.content =
    (firstLine.trim() ? `${firstLine}\n` : '') +
    state.getLines(start + 1, next, state.tShift[start], true) +
    (lastLine.trim() ? lastLine : '');
  token.map = [start, state.line];
  token.markup = '$$';
  return true;
}

export function useMathjaxSvg(md) {
  const mathDocument = mathjax.document('', {
    InputJax: new TeX({ packages: AllPackages }),
    OutputJax: new SVG({ fontCache: 'none' }),
  });

  const render = (content, display) => {
    const html = adaptor.outerHTML(mathDocument.convert(content, { display }));
    return display
      ? html.replace(/^<mjx-container /, '<mjx-container v-pre tabindex="0" ')
      : html.replace(/^<mjx-container /, '<mjx-container v-pre ');
  };

  md.inline.ruler.after('escape', 'math_inline', mathInline);
  md.block.ruler.after('blockquote', 'math_block', mathBlock, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });
  md.renderer.rules.math_inline = (tokens, idx) => render(tokens[idx].content, false);
  md.renderer.rules.math_block = (tokens, idx) => render(tokens[idx].content, true);
}
