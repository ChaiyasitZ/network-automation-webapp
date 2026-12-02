/**
 * Convert backend dry-run diff lines ({ type, symbol, text, existingLine })
 * into synchronized Side-by-Side rows.
 */
export function buildSideBySideRowsFromDiffLines(diffLines = []) {
  if (!Array.isArray(diffLines) || diffLines.length === 0) {
    return [];
  }

  const rows = [];
  let leftLineNo = 0;
  let rightLineNo = 0;

  for (const line of diffLines) {
    const type = line?.type || 'unchanged';
    const text = line?.text ?? '';

    if (type === 'unchanged') {
      rows.push({
        type: 'unchanged',
        leftLineNo: ++leftLineNo,
        leftText: text,
        leftType: 'unchanged',
        rightLineNo: ++rightLineNo,
        rightText: text,
        rightType: 'unchanged',
      });
    } else if (type === 'add') {
      rows.push({
        type: 'add',
        leftLineNo: null,
        leftText: '',
        leftType: 'empty',
        rightLineNo: ++rightLineNo,
        rightText: text,
        rightType: 'add',
      });
    } else {
      const removedBaseline = line?.existingLine || text.replace(/^no\s+/i, '');
      rows.push({
        type: 'remove',
        leftLineNo: ++leftLineNo,
        leftText: removedBaseline,
        leftType: 'remove',
        rightLineNo: ++rightLineNo,
        rightText: text,
        rightType: 'remove',
      });
    }
  }

  return rows;
}

function lcsDiffOps(midLeft, midRight) {
  const m = midLeft.length;
  const n = midRight.length;
  const cols = n + 1;
  const dp = new Uint32Array((m + 1) * cols);

  for (let i = m - 1; i >= 0; i--) {
    const rowOffset = i * cols;
    const nextRowOffset = (i + 1) * cols;
    for (let j = n - 1; j >= 0; j--) {
      if (midLeft[i] === midRight[j]) {
        dp[rowOffset + j] = 1 + dp[nextRowOffset + j + 1];
      } else {
        const down = dp[nextRowOffset + j];
        const right = dp[rowOffset + j + 1];
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (midLeft[i] === midRight[j]) {
      ops.push({ op: 'equal', text: midLeft[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      ops.push({ op: 'remove', text: midLeft[i] });
      i++;
    } else {
      ops.push({ op: 'add', text: midRight[j] });
      j++;
    }
  }

  while (i < m) {
    ops.push({ op: 'remove', text: midLeft[i++] });
  }
  while (j < n) {
    ops.push({ op: 'add', text: midRight[j++] });
  }

  return ops;
}

function greedyLookaheadDiffOps(midLeft, midRight) {
  const LOOKAHEAD = 32;
  const ops = [];
  let i = 0;
  let j = 0;

  while (i < midLeft.length && j < midRight.length) {
    if (midLeft[i] === midRight[j]) {
      ops.push({ op: 'equal', text: midLeft[i] });
      i++;
      j++;
      continue;
    }

    let foundRight = -1;
    const rightLimit = Math.min(midRight.length, j + LOOKAHEAD);
    for (let r = j + 1; r < rightLimit; r++) {
      if (midRight[r] === midLeft[i]) {
        foundRight = r - j;
        break;
      }
    }

    let foundLeft = -1;
    const leftLimit = Math.min(midLeft.length, i + LOOKAHEAD);
    for (let l = i + 1; l < leftLimit; l++) {
      if (midLeft[l] === midRight[j]) {
        foundLeft = l - i;
        break;
      }
    }

    if (foundRight !== -1 && (foundLeft === -1 || foundRight <= foundLeft)) {
      for (let k = 0; k < foundRight; k++) {
        ops.push({ op: 'add', text: midRight[j++] });
      }
    } else if (foundLeft !== -1) {
      for (let k = 0; k < foundLeft; k++) {
        ops.push({ op: 'remove', text: midLeft[i++] });
      }
    } else {
      ops.push({ op: 'remove', text: midLeft[i++] });
      ops.push({ op: 'add', text: midRight[j++] });
    }
  }

  while (i < midLeft.length) {
    ops.push({ op: 'remove', text: midLeft[i++] });
  }
  while (j < midRight.length) {
    ops.push({ op: 'add', text: midRight[j++] });
  }

  return ops;
}

/**
 * Compute aligned Side-by-Side diff rows and unified diffLines between two config texts.
 * Trims common prefix/suffix first, uses bounded DP LCS for normal configs, and falls back
 * gracefully to greedy lookahead alignment on very large divergent configs.
 */
export function computeLineDiff(leftText = '', rightText = '') {
  const splitLines = (value) =>
    typeof value === 'string' && value.length > 0 ? value.split(/\r?\n/) : [];

  const leftLines = splitLines(leftText);
  const rightLines = splitLines(rightText);

  let prefixLen = 0;
  while (
    prefixLen < leftLines.length &&
    prefixLen < rightLines.length &&
    leftLines[prefixLen] === rightLines[prefixLen]
  ) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < leftLines.length - prefixLen &&
    suffixLen < rightLines.length - prefixLen &&
    leftLines[leftLines.length - 1 - suffixLen] ===
      rightLines[rightLines.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const midLeft = leftLines.slice(prefixLen, leftLines.length - suffixLen);
  const midRight = rightLines.slice(prefixLen, rightLines.length - suffixLen);

  let midOps;
  if (midLeft.length === 0) {
    midOps = midRight.map((text) => ({ op: 'add', text }));
  } else if (midRight.length === 0) {
    midOps = midLeft.map((text) => ({ op: 'remove', text }));
  } else if (midLeft.length * midRight.length <= 2_000_000) {
    midOps = lcsDiffOps(midLeft, midRight);
  } else {
    midOps = greedyLookaheadDiffOps(midLeft, midRight);
  }

  const prefixOps = leftLines
    .slice(0, prefixLen)
    .map((text) => ({ op: 'equal', text }));
  const suffixOps = leftLines
    .slice(leftLines.length - suffixLen)
    .map((text) => ({ op: 'equal', text }));

  const allOps = [...prefixOps, ...midOps, ...suffixOps];

  const rows = [];
  const diffLines = [];
  let leftLineNo = 0;
  let rightLineNo = 0;
  let additions = 0;
  let removals = 0;
  let unchanged = 0;

  let idx = 0;
  while (idx < allOps.length) {
    if (allOps[idx].op === 'equal') {
      const text = allOps[idx].text;
      rows.push({
        type: 'unchanged',
        leftLineNo: ++leftLineNo,
        leftText: text,
        leftType: 'unchanged',
        rightLineNo: ++rightLineNo,
        rightText: text,
        rightType: 'unchanged',
      });
      diffLines.push({ type: 'unchanged', symbol: ' ', text });
      unchanged++;
      idx++;
      continue;
    }

    const remBlock = [];
    while (idx < allOps.length && allOps[idx].op === 'remove') {
      const text = allOps[idx].text;
      remBlock.push(text);
      diffLines.push({ type: 'remove', symbol: '-', text });
      removals++;
      idx++;
    }

    const addBlock = [];
    while (idx < allOps.length && allOps[idx].op === 'add') {
      const text = allOps[idx].text;
      addBlock.push(text);
      diffLines.push({ type: 'add', symbol: '+', text });
      additions++;
      idx++;
    }

    const pairCount = Math.max(remBlock.length, addBlock.length);
    for (let k = 0; k < pairCount; k++) {
      const hasLeft = k < remBlock.length;
      const hasRight = k < addBlock.length;
      rows.push({
        type: hasLeft && hasRight ? 'modified' : hasLeft ? 'remove' : 'add',
        leftLineNo: hasLeft ? ++leftLineNo : null,
        leftText: hasLeft ? remBlock[k] : '',
        leftType: hasLeft ? 'remove' : 'empty',
        rightLineNo: hasRight ? ++rightLineNo : null,
        rightText: hasRight ? addBlock[k] : '',
        rightType: hasRight ? 'add' : 'empty',
      });
    }
  }

  return {
    rows,
    diffLines,
    summary: { additions, removals, unchanged },
  };
}
