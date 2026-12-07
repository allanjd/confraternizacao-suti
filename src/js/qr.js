/**
 * Gerador puro de QR Code ISO/IEC 18004 (Byte Mode, ECC Nível M, Versões 1 a 12 — até 287 bytes).
 * Sem dependências externas: gera SVG nítido e compatível com leitores de Pix de todos os bancos.
 */

// Tabelas ISO/IEC 18004 para Nível de Correção M (15% de recuperação)
const VERSION_SPECS_M = [
  null, // índice 0 não utilizado
  { version: 1, totalCodewords: 26, dataCodewords: 16, ecPerBlock: 10, blocks: [[1, 16]], align: [] },
  { version: 2, totalCodewords: 44, dataCodewords: 28, ecPerBlock: 16, blocks: [[1, 28]], align: [6, 18] },
  { version: 3, totalCodewords: 70, dataCodewords: 44, ecPerBlock: 26, blocks: [[1, 44]], align: [6, 22] },
  { version: 4, totalCodewords: 100, dataCodewords: 64, ecPerBlock: 18, blocks: [[2, 32]], align: [6, 26] },
  { version: 5, totalCodewords: 134, dataCodewords: 86, ecPerBlock: 24, blocks: [[2, 43]], align: [6, 30] },
  { version: 6, totalCodewords: 172, dataCodewords: 108, ecPerBlock: 16, blocks: [[4, 27]], align: [6, 34] },
  { version: 7, totalCodewords: 196, dataCodewords: 124, ecPerBlock: 18, blocks: [[4, 31]], align: [6, 22, 38] },
  { version: 8, totalCodewords: 242, dataCodewords: 154, ecPerBlock: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
  { version: 9, totalCodewords: 292, dataCodewords: 182, ecPerBlock: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
  { version: 10, totalCodewords: 346, dataCodewords: 216, ecPerBlock: 26, blocks: [[4, 43], [1, 44]], align: [6, 28, 50] },
  { version: 11, totalCodewords: 404, dataCodewords: 254, ecPerBlock: 30, blocks: [[1, 50], [4, 51]], align: [6, 30, 54] },
  { version: 12, totalCodewords: 466, dataCodewords: 290, ecPerBlock: 22, blocks: [[6, 36], [2, 37]], align: [6, 32, 58] },
];

// Tabelas GF(256) com polinômio primitivo 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11D;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function selectVersion(byteLength) {
  for (let v = 1; v < VERSION_SPECS_M.length; v += 1) {
    const spec = VERSION_SPECS_M[v];
    const countBits = v <= 9 ? 8 : 16;
    const capacityBytes = Math.floor((spec.dataCodewords * 8 - 4 - countBits) / 8);
    if (byteLength <= capacityBytes) {
      return spec;
    }
  }
  throw new Error(`Texto muito longo para QR Code (${byteLength} bytes; máximo 287).`);
}

function encodeDataCodewords(bytes, spec) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Modo Byte (0100)
  pushBits(0b0100, 4);
  // Quantidade de bytes (8 bits para V1-9, 16 bits para V10-12)
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  // Bytes de dados
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8);
  }

  const maxBits = spec.dataCodewords * 8;
  // Terminador (até 4 zeros)
  const terminatorLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminatorLen; i += 1) bits.push(0);

  // Alinhamento em múltiplo de 8 bits
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | bits[i * 8 + j];
    }
    codewords[i] = b;
  }

  // Bytes de preenchimento alternados (0xEC, 0x11)
  const padBytes = [0xEC, 0x11];
  let padIdx = 0;
  for (let i = bits.length / 8; i < spec.dataCodewords; i += 1) {
    codewords[i] = padBytes[padIdx % 2];
    padIdx += 1;
  }

  return codewords;
}

function interleaveBlocks(dataCodewords, spec) {
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (const [blockCount, blockLen] of spec.blocks) {
    for (let b = 0; b < blockCount; b += 1) {
      const slice = dataCodewords.slice(offset, offset + blockLen);
      offset += blockLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeRemainder(slice, spec.ecPerBlock));
    }
  }

  const result = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) result.push(block[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const ec of ecBlocks) {
      result.push(ec[i]);
    }
  }

  return new Uint8Array(result);
}

function computeFormatBits(mask) {
  // ECC M = 00
  const data = (0b00 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x1F25 << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function buildMatrix(spec, finalCodewords) {
  const size = spec.version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size));

  const setFn = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = val ? 1 : 0;
      isFunction[r][c] = 1;
    }
  };

  // Finder patterns + separadores
  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const onBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const inCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setFn(top + r, left + c, inOuter && (onBorder || inCenter));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns (ignora apenas os 3 cantos ocupados pelos finder patterns)
  const align = spec.align;
  const lastAlign = align.length > 0 ? align[align.length - 1] : -1;
  for (const r of align) {
    for (const c of align) {
      const isFinderCorner =
        (r === 6 && c === 6) ||
        (r === 6 && c === lastAlign) ||
        (r === lastAlign && c === 6);
      if (isFinderCorner) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(r + dr, c + dc, dist === 2 || dist === 0);
        }
      }
    }
  }

  // Dark module fixo
  setFn(4 * spec.version + 9, 8, 1);

  // Reserva áreas de Format Information
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFn(8, i, 0);
      setFn(i, 8, 0);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFn(8, size - 1 - i, 0);
  }
  for (let i = 0; i < 7; i += 1) {
    setFn(size - 1 - i, 8, 0);
  }

  // Version Information (versões >= 7)
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const bit = (vBits >>> i) & 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  // Preenchimento dos bits de dados + ECC em zigue-zague
  let bitIdx = 0;
  const totalBits = finalCodewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        if (!isFunction[r][c]) {
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (finalCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx += 1;
          }
          modules[r][c] = bit;
        }
      }
    }
    upward = !upward;
  }

  // Seleciona melhor máscara (0..7)
  let bestMask = 0;
  let bestPenalty = Infinity;
  let bestGrid = null;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = modules.map((row) => Uint8Array.from(row));
    applyMask(candidate, isFunction, mask);
    writeFormatInfo(candidate, computeFormatBits(mask));
    const penalty = evaluatePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  return { size, version: spec.version, mask: bestMask, modules: bestGrid };
}

function maskCondition(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMask(grid, isFunction, mask) {
  const size = grid.length;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (!isFunction[r][c] && maskCondition(mask, r, c)) {
        grid[r][c] ^= 1;
      }
    }
  }
}

function writeFormatInfo(grid, formatBits) {
  const size = grid.length;
  // Cópia 1 (ao redor do finder superior-esquerdo)
  for (let i = 0; i <= 5; i += 1) grid[8][i] = (formatBits >>> (14 - i)) & 1;
  grid[8][7] = (formatBits >>> 8) & 1;
  grid[8][8] = (formatBits >>> 7) & 1;
  grid[7][8] = (formatBits >>> 6) & 1;
  for (let i = 9; i < 15; i += 1) grid[14 - i][8] = (formatBits >>> (14 - i)) & 1;

  // Cópia 2 (inferior-esquerdo e superior-direito)
  for (let i = 0; i < 7; i += 1) grid[size - 1 - i][8] = (formatBits >>> (14 - i)) & 1;
  for (let i = 7; i < 15; i += 1) grid[8][size - 15 + i] = (formatBits >>> (14 - i)) & 1;
}

function evaluatePenalty(grid) {
  const size = grid.length;
  let penalty = 0;

  // Regra 1: sequências >= 5 módulos iguais por linha e coluna
  for (let r = 0; r < size; r += 1) {
    let runRow = 1;
    let runCol = 1;
    for (let c = 1; c < size; c += 1) {
      if (grid[r][c] === grid[r][c - 1]) {
        runRow += 1;
        if (runRow === 5) penalty += 3;
        else if (runRow > 5) penalty += 1;
      } else {
        runRow = 1;
      }

      if (grid[c][r] === grid[c - 1][r]) {
        runCol += 1;
        if (runCol === 5) penalty += 3;
        else if (runCol > 5) penalty += 1;
      } else {
        runCol = 1;
      }
    }
  }

  // Regra 2: blocos 2x2 da mesma cor
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Regra 4: proporção de módulos escuros
  let dark = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) dark += grid[r][c];
  }
  const percent = (dark * 100) / (size * size);
  const k = Math.floor(Math.abs(percent - 50) / 5);
  penalty += k * 10;

  return penalty;
}

/**
 * Codifica uma string (ex.: Pix BR Code) em matriz de QR Code.
 * @param {string} text
 */
export function encodeQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text));
  const spec = selectVersion(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, spec);
  const finalCodewords = interleaveBlocks(dataCodewords, spec);
  return buildMatrix(spec, finalCodewords);
}

/**
 * Renderiza uma string em SVG de QR Code com zona de silêncio padrão (4 módulos).
 * @param {string} text
 * @param {{ margin?: number, darkColor?: string, lightColor?: string }} [options]
 * @returns {string}
 */
export function renderQrSvg(text, options = {}) {
  const { size, modules } = encodeQrMatrix(text);
  const margin = options.margin ?? 4;
  const darkColor = options.darkColor || '#000000';
  const lightColor = options.lightColor || '#FFFFFF';
  const total = size + margin * 2;

  const paths = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) {
        paths.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="QR Code Pix" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${lightColor}"/><path d="${paths.join('')}" fill="${darkColor}"/></svg>`;
}
