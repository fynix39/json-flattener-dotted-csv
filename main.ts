// Fastest Nested JSON Flattener to Dotted CSV.
//
// Strategy: a single hand-written pass over the input bytes (held as a
// latin1 string, one char per byte, so raw UTF-8 passes through untouched
// and \uXXXX escapes are re-encoded to UTF-8 bytes). Nested objects are
// flattened through a path trie: each distinct key path is a node that
// caches its dotted column name and column id, so repeated shapes cost one
// Map lookup per key. Rows are kept sparse (column id + finished CSV cell
// per present field); at the end columns are sorted once (UTF-16 order via
// decoded names), each row's cells are ordered by column position, and the
// output is emitted with comma runs for the empty cells. Numbers and array
// texts are copied verbatim from the input, which the rules guarantee are
// already in JSON.stringify form (arrays modulo inter-token whitespace).

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

let s = '';
let i = 0;
const colId = new Map();
let names = [];
let root = null;
let needQ = false; // set by parseStr(true): cell needs CSV quotes
const NONASCII = /[^\x00-\x7f]/;

function skipWs() {
  let c;
  while ((c = s.charCodeAt(i)) === 32 || c === 10 || c === 9 || c === 13) i++;
}

function hex4(j) {
  let v = 0;
  for (let k = 0; k < 4; k++) {
    const c = s.charCodeAt(j + k);
    v = (v << 4) | (c <= 57 ? c - 48 : (c | 32) - 87);
  }
  return v;
}

// Encode one code point as UTF-8 bytes in a latin1 string.
function utf8(cp) {
  if (cp < 128) return String.fromCharCode(cp);
  if (cp < 2048) return String.fromCharCode(192 | (cp >> 6), 128 | (cp & 63));
  if (cp < 65536)
    return String.fromCharCode(224 | (cp >> 12), 128 | ((cp >> 6) & 63), 128 | (cp & 63));
  return String.fromCharCode(
    240 | (cp >> 18),
    128 | ((cp >> 12) & 63),
    128 | ((cp >> 6) & 63),
    128 | (cp & 63)
  );
}

// Parse a JSON string at i (the opening quote); return its decoded text as
// UTF-8 bytes in a latin1 string.
function parseStr(cell) {
  const ss = s;
  const start = i + 1;
  let end = start;
  let bs = -1;
  while (true) {
    const c = ss.charCodeAt(end);
    if (c === 34) break;
    if (c === 92) { bs = end; break; }
    end++;
    if (end - start === 48) {
      const nq = ss.indexOf('"', end);
      const nb = ss.indexOf('\\', end);
      if (nb !== -1 && nb < nq) bs = nb; else end = nq;
      break;
    }
  }
  if (bs === -1) {
    i = end + 1;
    const raw = ss.slice(start, end);
    // Raw JSON string text cannot hold a quote, LF or CR; only a comma
    // can force CSV quoting.
    if (cell) needQ = raw.includes(',');
    return raw;
  }
  needQ = false;
  let out = '';
  let seg = start;
  let j = bs;
  while (true) {
    const piece = ss.slice(seg, j);
    if (cell && !needQ && piece.includes(',')) needQ = true;
    out += piece;
    const e = ss.charCodeAt(j + 1);
    if (e === 117) {
      // \uXXXX, possibly a surrogate pair
      let cp = 0;
      for (let k = 2; k < 6; k++) {
        const hc = ss.charCodeAt(j + k);
        cp = (cp << 4) | (hc <= 57 ? hc - 48 : (hc | 32) - 87);
      }
      j += 6;
      if (
        cp >= 0xd800 &&
        cp <= 0xdbff &&
        ss.charCodeAt(j) === 92 &&
        ss.charCodeAt(j + 1) === 117
      ) {
        const lo = hex4(j + 2);
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
        j += 6;
      }
      if (cell && (cp === 44 || cp === 34 || cp === 10 || cp === 13)) needQ = true;
      out += cp < 128 ? String.fromCharCode(cp) : utf8(cp);
    } else {
      if (cell && (e === 110 || e === 114 || e === 34)) needQ = true;
      out +=
        e === 110 ? '\n' : e === 114 ? '\r' : e === 116 ? '\t' : e === 98 ? '\b' : e === 102 ? '\f' : ss[j + 1];
      j += 2;
    }
    seg = j;
    let nb = -1;
    let nq = j;
    while (true) {
      const c = ss.charCodeAt(nq);
      if (c === 34) break;
      if (c === 92) { nb = nq; break; }
      nq++;
    }
    if (nb === -1) {
      const tail = ss.slice(seg, nq);
      if (cell && !needQ && tail.includes(',')) needQ = true;
      out += tail;
      i = nq + 1;
      return out;
    }
    j = nb;
  }
}

// Parse an array value at i; return its finished CSV cell. The array text
// minus inter-token whitespace is exactly JSON.stringify(array).
function parseArrayCell() {
  const ss = s;
  const start = i;
  let j = i;
  let depth = 0;
  let inStr = false;
  let hasWs = false;
  let sawQ = false;
  let sawComma = false;
  while (true) {
    const c = ss.charCodeAt(j);
    if (c === 34) sawQ = true;
    else if (c === 44) sawComma = true;
    if (inStr) {
      if (c === 92) j++;
      else if (c === 34) inStr = false;
    } else if (c === 34) inStr = true;
    else if (c === 91 || c === 123) depth++;
    else if (c === 93 || c === 125) {
      depth--;
      if (depth === 0) {
        j++;
        break;
      }
    } else if (c === 32 || c === 10 || c === 9 || c === 13) hasWs = true;
    j++;
  }
  i = j;
  let txt;
  if (!hasWs) {
    txt = ss.slice(start, j);
  } else {
    txt = '';
    let seg = start;
    inStr = false;
    for (let k = start; k < j; k++) {
      const c = ss.charCodeAt(k);
      if (inStr) {
        if (c === 92) k++;
        else if (c === 34) inStr = false;
      } else if (c === 34) inStr = true;
      else if (c === 32 || c === 10 || c === 9 || c === 13) {
        txt += ss.slice(seg, k);
        seg = k + 1;
      }
    }
    txt += ss.slice(seg, j);
  }
  if (sawQ) return '"' + txt.replaceAll('"', '""') + '"';
  if (sawComma) return '"' + txt + '"';
  return txt;
}

function parseObj(node, cells) {
  const ss = s;
  i++; // {
  if (ss.charCodeAt(i) <= 32) skipWs();
  if (ss.charCodeAt(i) === 125) {
    i++;
    return;
  }
  while (true) {
    const key = parseStr(false);
    let child = node.kids.get(key);
    if (child === undefined) {
      child = { kids: new Map(), name: node.name ? node.name + '.' + key : key, id: -1 };
      node.kids.set(key, child);
    }
    if (ss.charCodeAt(i) <= 32) skipWs();
    i++; // :
    if (ss.charCodeAt(i) <= 32) skipWs();
    const c = ss.charCodeAt(i);
    if (c === 123) {
      parseObj(child, cells);
    } else {
      if (child.id < 0) {
        let id = colId.get(child.name);
        if (id === undefined) {
          id = names.length;
          colId.set(child.name, id);
          names.push(child.name);
        }
        child.id = id;
      }
      if (c === 34) {
        const v = parseStr(true);
        cells.push(child.id, needQ ? '"' + v.replaceAll('"', '""') + '"' : v);
      } else if (c === 91) {
        cells.push(child.id, parseArrayCell());
      } else if (c === 116) {
        i += 4;
        cells.push(child.id, 'true');
      } else if (c === 102) {
        i += 5;
        cells.push(child.id, 'false');
      } else if (c === 110) {
        i += 4; // null: column named, cell empty (same as missing)
      } else {
        const st = i;
        let cc;
        while (((cc = ss.charCodeAt(i)) >= 45 && cc <= 57) || cc === 101 || cc === 69 || cc === 43) i++;
        cells.push(child.id, ss.slice(st, i));
      }
    }
    if (ss.charCodeAt(i) <= 32) skipWs();
    if (ss.charCodeAt(i) === 44) {
      i++;
      if (ss.charCodeAt(i) <= 32) skipWs();
      continue;
    }
    i++; // }
    return;
  }
}

function run(buf) {
  s = buf.toString('latin1');
  i = 0;
  colId.clear();
  names = [];
  root = { kids: new Map(), name: '', id: -1 };
  const rows = [];
  if (s.charCodeAt(i) <= 32) skipWs();
  i++; // [
  if (s.charCodeAt(i) <= 32) skipWs();
  if (s.charCodeAt(i) !== 93) {
    while (true) {
      const cells = [];
      parseObj(root, cells);
      rows.push(cells);
      if (s.charCodeAt(i) <= 32) skipWs();
      if (s.charCodeAt(i) === 44) {
        i++;
        if (s.charCodeAt(i) <= 32) skipWs();
        continue;
      }
      break;
    }
  }
  // Sort column ids by decoded name in UTF-16 code-unit order.
  const dec = names.map((nm) => (NONASCII.test(nm) ? Buffer.from(nm, 'latin1').toString('utf8') : nm));
  const order = names.map((_, x) => x).sort((x, y) => (dec[x] < dec[y] ? -1 : 1));
  const pos = new Int32Array(names.length);
  for (let k = 0; k < order.length; k++) pos[order[k]] = k;
  const parts = [];
  for (let k = 0; k < order.length; k++) {
    if (k) parts.push(',');
    const nm = names[order[k]];
    parts.push(
      nm.includes(',') || nm.includes('"') || nm.includes('\n') || nm.includes('\r')
        ? '"' + nm.replaceAll('"', '""') + '"'
        : nm
    );
  }
  const commas = ','.repeat(Math.max(0, names.length - 1));
  const last = names.length - 1;
  for (let r = 0; r < rows.length; r++) {
    parts.push('\n');
    const cells = rows[r];
    const m = cells.length >> 1;
    if (m === 0) {
      parts.push(commas);
      continue;
    }
    for (let a = 0; a < m; a++) cells[a + a] = pos[cells[a + a]];
    if (m < 24) {
      for (let a = 1; a < m; a++) {
        const pv = cells[a + a];
        const vv = cells[a + a + 1];
        let b = a - 1;
        while (b >= 0 && cells[b + b] > pv) {
          cells[b + b + 2] = cells[b + b];
          cells[b + b + 3] = cells[b + b + 1];
          b--;
        }
        cells[b + b + 2] = pv;
        cells[b + b + 3] = vv;
      }
      let prev = 0;
      for (let a = 0; a < m; a++) {
        const pp = cells[a + a];
        if (pp > prev) parts.push(commas.slice(0, pp - prev));
        parts.push(cells[a + a + 1]);
        prev = pp;
      }
      if (prev < last) parts.push(commas.slice(0, last - prev));
    } else {
      const idx = Array.from({ length: m }, (_, x) => x).sort((x, y) => cells[x + x] - cells[y + y]);
      let prev = 0;
      for (const x of idx) {
        const pp = cells[x + x];
        if (pp > prev) parts.push(commas.slice(0, pp - prev));
        parts.push(cells[x + x + 1]);
        prev = pp;
      }
      if (prev < last) parts.push(commas.slice(0, last - prev));
    }
  }
  parts.push('\n');
  return parts.join('');
}

const file = readdirSync('/input')[0];
const id = file.endsWith('.in') ? file.slice(0, -3) : file;
writeFileSync('/output/' + id + '.out', run(readFileSync('/input/' + file)), 'latin1');
