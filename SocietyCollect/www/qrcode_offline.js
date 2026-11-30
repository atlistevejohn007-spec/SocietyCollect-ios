/*
 * SocietyERP Offline QR Code Encoder (Byte Mode, Versions 1..10, ECC-L, Mask 0)
 * 100% Pure JavaScript — zero external dependencies, works completely offline inside APK & PWA.
 */
(function (global) {
  "use strict";

  const QR_VER_L = {
    1:  [26,   7, 1],
    2:  [44,  10, 1],
    3:  [70,  15, 1],
    4:  [100, 20, 1],
    5:  [134, 26, 1],
    6:  [172, 18, 2],
    7:  [196, 20, 2],
    8:  [242, 24, 2],
    9:  [292, 30, 2],
    10: [346, 18, 4]
  };

  const ALIGN_POS = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42],
    9: [6, 26, 46],
    10: [6, 28, 50]
  };

  const VERSION_BCH = {
    7:  0x07C94,
    8:  0x085BC,
    9:  0x09A99,
    10: 0x0A4D3
  };

  const GF_EXP = new Array(512).fill(0);
  const GF_LOG = new Array(256).fill(0);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11D;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();

  function gfMul(a, b) {
    return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenPoly(deg) {
    let poly = [1];
    for (let i = 0; i < deg; i++) {
      const nxt = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        nxt[j] ^= poly[j];
        nxt[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
      }
      poly = nxt;
    }
    return poly;
  }

  function rsEncode(data, ecLen) {
    const gen = rsGenPoly(ecLen);
    const res = data.concat(new Array(ecLen).fill(0));
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (coef !== 0) {
        for (let j = 1; j < gen.length; j++) {
          res[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return res.slice(data.length);
  }

  function toUtf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") {
      return Array.from(new TextEncoder().encode(str));
    }
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 128) out.push(c);
      else if (c < 2048) out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
      else out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  function encodeMatrix(text) {
    const raw = toUtf8Bytes(String(text || ""));
    const n = raw.length;
    let ver = null;
    for (let v = 1; v <= 10; v++) {
      const [totCw, ecCw, blocks] = QR_VER_L[v];
      const dataCw = totCw - ecCw * blocks;
      const hdrBits = 4 + (v < 10 ? 8 : 16);
      if (hdrBits + n * 8 <= dataCw * 8) {
        ver = v;
        break;
      }
    }
    if (!ver) throw new Error("UPI text exceeds offline QR capacity.");

    const [totCw, ecCw, blocks] = QR_VER_L[ver];
    const dataCw = totCw - ecCw * blocks;

    const bits = [];
    function pushBits(val, len) {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    }

    pushBits(4, 4); // Byte mode
    pushBits(n, ver < 10 ? 8 : 16);
    for (let i = 0; i < n; i++) pushBits(raw[i], 8);
    const rem = dataCw * 8 - bits.length;
    pushBits(0, Math.min(4, rem));
    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let val = 0;
      for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
      dataBytes.push(val);
    }
    const pad = [0xEC, 0x11];
    let pi = 0;
    while (dataBytes.length < dataCw) {
      dataBytes.push(pad[pi & 1]);
      pi++;
    }

    const longBlocks = dataCw % blocks;
    const shortBlocks = blocks - longBlocks;
    const shortLen = Math.floor(dataCw / blocks);

    const dBlocks = [];
    const eBlocks = [];
    let pos = 0;
    for (let b = 0; b < blocks; b++) {
      const blen = shortLen + (b >= shortBlocks ? 1 : 0);
      const blk = dataBytes.slice(pos, pos + blen);
      pos += blen;
      dBlocks.push(blk);
      eBlocks.push(rsEncode(blk, ecCw));
    }

    const codewords = [];
    const maxD = Math.max.apply(null, dBlocks.map((b) => b.length));
    for (let i = 0; i < maxD; i++) {
      for (let b = 0; b < dBlocks.length; b++) {
        if (i < dBlocks[b].length) codewords.push(dBlocks[b][i]);
      }
    }
    for (let i = 0; i < ecCw; i++) {
      for (let b = 0; b < eBlocks.length; b++) {
        codewords.push(eBlocks[b][i]);
      }
    }

    const size = 17 + 4 * ver;
    const grid = Array.from({ length: size }, () => new Array(size).fill(0));
    const isFunc = Array.from({ length: size }, () => new Array(size).fill(false));

    function setFunc(r, c, val) {
      if (r >= 0 && r < size && c >= 0 && c < size) {
        grid[r][c] = val ? 1 : 0;
        isFunc[r][c] = true;
      }
    }

    function placeFinder(r0, c0) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r >= 0 && r < size && c >= 0 && c < size) {
            const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
            const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
            const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
            setFunc(r, c, inOuter && (inBorder || inCore));
          }
        }
      }
    }

    placeFinder(0, 0);
    placeFinder(0, size - 7);
    placeFinder(size - 7, 0);

    const apos = ALIGN_POS[ver];
    for (let i = 0; i < apos.length; i++) {
      for (let j = 0; j < apos.length; j++) {
        const r0 = apos[i], c0 = apos[j];
        if (isFunc[r0][c0]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            setFunc(r0 + dr, c0 + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }

    for (let i = 8; i < size - 8; i++) {
      if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
      if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
    }

    setFunc(4 * ver + 9, 8, 1);

    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        setFunc(8, i, 0);
        setFunc(i, 8, 0);
      }
    }
    for (let i = 0; i < 8; i++) {
      setFunc(8, size - 1 - i, 0);
      setFunc(size - 1 - i, 8, 0);
    }

    if (ver >= 7) {
      const vinfo = VERSION_BCH[ver];
      for (let i = 0; i < 18; i++) {
        const bit = (vinfo >> i) & 1;
        const r = Math.floor(i / 3);
        const c = size - 11 + (i % 3);
        setFunc(r, c, bit);
        setFunc(c, r, bit);
      }
    }

    const bitStream = [];
    for (let i = 0; i < codewords.length; i++) {
      for (let b = 7; b >= 0; b--) bitStream.push((codewords[i] >> b) & 1);
    }

    let bi = 0;
    let up = true;
    let col = size - 1;
    while (col > 0) {
      if (col === 6) col -= 1;
      for (let step = 0; step < size; step++) {
        const row = up ? (size - 1 - step) : step;
        for (let dc = 0; dc >= -1; dc--) {
          const c = col + dc;
          if (!isFunc[row][c]) {
            let b = bi < bitStream.length ? bitStream[bi] : 0;
            bi++;
            if ((row + c) % 2 === 0) b ^= 1;
            grid[row][c] = b;
          }
        }
      }
      col -= 2;
      up = !up;
    }

    const fmt = 0x77C4; // ECC-L + Mask 0
    for (let i = 0; i < 6; i++) setFunc(8, i, (fmt >> (14 - i)) & 1);
    setFunc(8, 7, (fmt >> 8) & 1);
    setFunc(8, 8, (fmt >> 7) & 1);
    setFunc(7, 8, (fmt >> 6) & 1);
    for (let i = 0; i < 6; i++) setFunc(5 - i, 8, (fmt >> (5 - i)) & 1);
    for (let i = 0; i < 7; i++) setFunc(size - 1 - i, 8, (fmt >> (14 - i)) & 1);
    for (let i = 0; i < 8; i++) setFunc(8, size - 8 + i, (fmt >> (7 - i)) & 1);

    return grid;
  }

  function toSvg(text, pxSize) {
    const m = encodeMatrix(text);
    const sz = m.length;
    const quiet = 3;
    const total = sz + quiet * 2;
    const w = pxSize || 210;
    let paths = "";
    for (let r = 0; r < sz; r++) {
      for (let c = 0; c < sz; c++) {
        if (m[r][c]) {
          paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${w}" height="${w}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#FFFFFF"/><path d="${paths}" fill="#000000"/></svg>`;
  }

  global.OfflineQR = { encodeMatrix, toSvg };
})(window);
