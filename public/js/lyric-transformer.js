/**
 * Creative Poetic-Code Lyric Compiler & Word-Level Synchronization Engine
 *
 * Reinterprets song lyrics into expressive, visually compelling programming syntax
 * (chained methods, labels, variables, logical connectors, conditionals, nested
 * calls, and block scopes) while preserving the meaning, sequence, and integrity
 * of the original song and keeping 100% word-by-word vocal synchronization.
 */

const STOP_WORDS_STRIP = new Set([
  'the', 'a', 'an', 'el', 'la', 'los', 'las', 'un', 'una'
]);

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const JA_PARTICLE_RE = /^[のはがをにへとでもやかよねぞぜてだな]$/;
const JA_WORD_SEGMENTER = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('ja', { granularity: 'word' })
  : null;

function cleanAscii(word) {
  return (word || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}_]/gu, '');
}

/**
 * Split a lyric line into expressive word units, keeping space-separated languages
 * intact and intelligently segmenting unspaced Japanese/CJK lines (e.g. anime openings).
 */
function splitLyricWords(rawText) {
  const chunks = (rawText || '').trim().split(/\s+/).filter(Boolean);
  if (!JA_WORD_SEGMENTER || chunks.length === 0) return chunks;

  const segmented = [];
  for (const chunk of chunks) {
    if (!CJK_CHAR_RE.test(chunk) || chunk.length < 3) {
      segmented.push(chunk);
      continue;
    }
    const parts = [];
    for (const seg of JA_WORD_SEGMENTER.segment(chunk)) {
      const s = seg.segment.trim();
      if (!s) continue;
      if (seg.isWordLike || cleanAscii(s)) {
        parts.push(s);
      } else if (parts.length > 0 && /^[！？!?。、….,]$/.test(s)) {
        parts[parts.length - 1] += s;
      }
    }
    if (parts.length <= 1) {
      segmented.push(chunk);
      continue;
    }
    // Glue single-kana Japanese grammatical particles (の, を, が, に, て, etc.) onto preceding stem
    // when phrase segmentation is dense so poetic-code expressions stay clean & rhythmic
    const compact = [];
    for (const p of parts) {
      if (compact.length > 0 && JA_PARTICLE_RE.test(p)) {
        compact[compact.length - 1] += p;
      } else {
        compact.push(p);
      }
    }
    segmented.push(...compact);
  }
  return segmented;
}

function toCamelIdent(words, fallback = 'signal') {
  const cleaned = words.map(cleanAscii).filter(Boolean);
  if (cleaned.length === 0) return fallback;
  return cleaned
    .map((w, i) => {
      if (!/^[a-zA-Z]/.test(w)) return w;
      const low = w.toLowerCase();
      if (i === 0) return /^\d/.test(low) ? `_${low}` : low;
      return low.charAt(0).toUpperCase() + low.slice(1);
    })
    .join('');
}

function makeTokensLine(tokens, indent = 0, meta = {}) {
  const indentStr = '  '.repeat(Math.max(0, indent));
  const fullTokens = indentStr
    ? [{ text: indentStr, type: 'whitespace' }, ...tokens]
    : [...tokens];
  const rawText = fullTokens.map((t) => t.text).join('');
  return {
    tokens: fullTokens,
    text: rawText,
    indent,
    ...meta
  };
}

function lyricLine(tokens, indent, item, wordRange = null, partText = null) {
  const textPart = partText ?? item.text;
  const wordCount = item.text.trim().split(/\s+/).filter(Boolean).length;
  return makeTokensLine(tokens, indent, {
    role: 'lyric',
    kind: /^\(.*\)$/.test(textPart.trim()) ? 'lyric_whisper' : 'lyric',
    sourceLyric: item.text,
    lyricPart: textPart,
    lineIndex: item.lineIndex,
    time: item.time,
    wordRange: wordRange || [0, wordCount]
  });
}

function decorLine(tokens, indent = 0, decorKind = 'structural') {
  return makeTokensLine(tokens, indent, {
    role: 'code_decor',
    decorKind,
    sourceLyric: ''
  });
}

/**
 * Parse LRC timestamp if present: [mm:ss.xx] text
 */
function parseLineWithTimestamp(rawLine) {
  const lrcMatch = rawLine.match(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)$/);
  if (lrcMatch) {
    const mins = parseInt(lrcMatch[1], 10);
    const secs = parseInt(lrcMatch[2], 10);
    const msStr = lrcMatch[3] || '0';
    const ms = parseInt(msStr.padEnd(3, '0'), 10);
    return {
      time: mins * 60 + secs + ms / 1000,
      content: lrcMatch[4].trim()
    };
  }
  return { time: null, content: rawLine.trim() };
}

/**
 * Helper to turn a slice of raw lyric words into chained dot-notation tokens:
 * e.g. ["another", "way", "to", "feel"] -> anotherWay.toFeel
 * or ["your", "self"] -> your.self
 */
function wordsToChainedTokens(words, { endWithCall = false, highlightLastAsValue = false } = {}) {
  const cleanWords = words.map(cleanAscii).filter(Boolean);
  if (cleanWords.length === 0) return [{ text: 'signal', type: 'variable' }];

  if (cleanWords.length === 1) {
    const w = cleanWords[0].toLowerCase();
    if (endWithCall) {
      return [
        { text: w, type: 'function' },
        { text: '()', type: 'punctuation' }
      ];
    }
    return [{ text: w, type: highlightLastAsValue ? 'value_ident' : 'variable' }];
  }

  if (cleanWords.length === 2) {
    const first = cleanWords[0].toLowerCase();
    const second = cleanWords[1].toLowerCase();
    if (endWithCall) {
      return [
        { text: toCamelIdent(cleanWords), type: 'function' },
        { text: '()', type: 'punctuation' }
      ];
    }
    return [
      { text: first, type: 'variable' },
      { text: '.', type: 'punctuation' },
      { text: second, type: highlightLastAsValue ? 'value_ident' : 'variable' }
    ];
  }

  // 3+ words: `subj.method(arg1.arg2)` or nested `you.know(you.didntLose(your.self))`
  if (cleanWords.length >= 6) {
    const subj = cleanWords[0].toLowerCase();
    const method = cleanWords[1].toLowerCase();
    const innerSubj = cleanWords[2].toLowerCase();
    const innerMethod = toCamelIdent(cleanWords.slice(3, 5));
    const tail = cleanWords.slice(5);
    const tailTokens =
      tail.length === 1
        ? [{ text: tail[0].toLowerCase(), type: 'value_ident' }]
        : [
            { text: toCamelIdent(tail.slice(0, 1)), type: 'variable' },
            { text: '.', type: 'punctuation' },
            { text: toCamelIdent(tail.slice(1)), type: 'value_ident' }
          ];
    return [
      { text: subj, type: 'variable' },
      { text: '.', type: 'punctuation' },
      { text: method, type: 'function' },
      { text: '(', type: 'punctuation' },
      { text: innerSubj, type: 'variable' },
      { text: '.', type: 'punctuation' },
      { text: innerMethod, type: 'function' },
      { text: '(', type: 'punctuation' },
      ...tailTokens,
      { text: '))', type: 'punctuation' }
    ];
  }

  const subj = cleanWords.length === 4 ? toCamelIdent(cleanWords.slice(0, 2)) : cleanWords[0].toLowerCase();
  const methodSlice = cleanWords.length === 4 ? cleanWords.slice(2, 3) : cleanWords.slice(1, 3);
  const rest = cleanWords.length === 4 ? cleanWords.slice(3) : cleanWords.slice(3);
  const method = toCamelIdent(methodSlice);

  const tokens = [
    { text: subj, type: 'variable' },
    { text: '.', type: 'punctuation' },
    { text: method, type: 'function' }
  ];

  if (rest.length > 0) {
    tokens.push({ text: '(', type: 'punctuation' });
    if (rest.length === 1) {
      tokens.push({ text: rest[0].toLowerCase(), type: 'value_ident' });
    } else if (rest.length === 2) {
      tokens.push(
        { text: rest[0].toLowerCase(), type: 'variable' },
        { text: '.', type: 'punctuation' },
        { text: rest[1].toLowerCase(), type: 'value_ident' }
      );
    } else {
      tokens.push(
        { text: toCamelIdent(rest.slice(0, 2)), type: 'variable' },
        { text: '.', type: 'punctuation' },
        { text: toCamelIdent(rest.slice(2)), type: 'value_ident' }
      );
    }
    tokens.push({ text: ')', type: 'punctuation' });
  } else if (endWithCall) {
    tokens.push({ text: '()', type: 'punctuation' });
  }

  return tokens;
}

/**
 * Convert a single lyric item into expressive poetic-code tokens,
 * preserving meaning, sequence, and word order while alternating rich syntax forms.
 */
function expressLyricAsPoeticCode(item, ctx) {
  const raw = item.text.trim();
  const words = splitLyricWords(raw);
  const indent = ctx.openScopes.length;

  // 1. Parenthetical / whispered line -> /* ... */
  if (/^\(.*\)$/.test(raw)) {
    const inner = raw.slice(1, -1).trim();
    return {
      lines: [lyricLine([{ text: `/* ${inner} */`, type: 'comment' }], indent, item)],
      closePendingCall: false
    };
  }

  // Close an unclosed soft-open call from previous line if needed? Handled at block/line boundaries
  const lower0 = cleanAscii(words[0] || '').toLowerCase();
  const lower1 = cleanAscii(words[1] || '').toLowerCase();

  // 2. Leading connector: "So ...", "Así que ...", "Entonces ..."
  if ((lower0 === 'so' || lower0 === 'entonces' || lower0 === 'then') && words.length >= 2) {
    const rest = words.slice(1);
    const callTokens = wordsToChainedTokens(rest, { endWithCall: true });
    return {
      lines: [
        lyricLine(
          [
            { text: `${lower0}: `, type: 'keyword' },
            ...callTokens,
            { text: ';', type: 'punctuation' }
          ],
          indent,
          item
        )
      ]
    };
  }

  // 3. Leading logical connector: "And ...", "Or ...", "But ...", "Y ...", "O ...", "Pero ..."
  if (/^(and|or|but|y|o|pero)$/i.test(lower0) && words.length >= 2) {
    const op = lower0 === 'or' || lower0 === 'o' ? '|| ' : '&& ';
    const rest = words.slice(1);
    const restLow0 = cleanAscii(rest[0]).toLowerCase();

    // "And let yourself go" -> && let yourself = go;
    if (restLow0 === 'let' && rest.length >= 3) {
      const subj = toCamelIdent([rest[1]]);
      const rhs = rest.slice(2);
      const rhsTokens = wordsToChainedTokens(rhs, { highlightLastAsValue: true });
      return {
        lines: [
          lyricLine(
            [
              { text: op, type: 'operator' },
              { text: 'let ', type: 'keyword' },
              { text: subj, type: 'variable' },
              { text: ' = ', type: 'operator' },
              ...rhsTokens,
              { text: ';', type: 'punctuation' }
            ],
            indent,
            item
          )
        ]
      };
    }

    // "And no way out" -> && !way(out);
    if (/^(no|not|never|nunca|jamas|sin)$/i.test(restLow0) && rest.length >= 2) {
      const negRest = rest.slice(1);
      return {
        lines: [
          lyricLine(
            [
              { text: op, type: 'operator' },
              { text: '!', type: 'operator' },
              { text: restLow0, type: 'keyword' },
              { text: '(', type: 'punctuation' },
              ...wordsToChainedTokens(negRest, { highlightLastAsValue: true }),
              { text: ');', type: 'punctuation' }
            ],
            indent,
            item
          )
        ]
      };
    }

    return {
      lines: [
        lyricLine(
          [
            { text: op, type: 'operator' },
            ...wordsToChainedTokens(rest, { endWithCall: true }),
            { text: ';', type: 'punctuation' }
          ],
          indent,
          item
        )
      ]
    };
  }

  // 4. Conditionals & Loops: "If ...", "Si ...", "When ...", "Cuando ...", "While ...", "Mientras ...", "Until ..."
  if (/^(if|si|when|cuando|while|mientras|until|hasta|unless|aunque)$/i.test(lower0) && words.length >= 2) {
    const kw = lower0 === 'si' ? 'if' : lower0 === 'cuando' ? 'when' : lower0 === 'mientras' ? 'while' : lower0;
    const commaIdx = raw.indexOf(',');

    // Two-clause conditional: "If you feel the pulse, never let it die" ->
    //   if (you.feel(the.pulse)) {
    //     never.let(it.die);
    //   }
    if (commaIdx > 3 && commaIdx < raw.length - 3) {
      const leftStr = raw.slice(0, commaIdx).trim();
      const rightStr = raw.slice(commaIdx + 1).trim();
      const leftWords = leftStr.split(/\s+/).filter(Boolean);
      const rightWords = rightStr.split(/\s+/).filter(Boolean);

      if (leftWords.length >= 2 && rightWords.length >= 2) {
        const condInner = leftWords.slice(1);
        const condExpr =
          condInner.length <= 2
            ? condInner.map((w, idx) => ({
                text: (idx > 0 ? ' ' : '') + cleanAscii(w).toLowerCase(),
                type: idx === 0 ? 'variable' : 'value_ident'
              }))
            : wordsToChainedTokens(condInner, { highlightLastAsValue: true });

        const line1 = lyricLine(
          [
            { text: `${kw} `, type: 'keyword' },
            { text: '(', type: 'punctuation' },
            ...condExpr,
            { text: ') {', type: 'punctuation' }
          ],
          indent,
          item,
          [0, leftWords.length],
          leftStr
        );

        const line2 = lyricLine(
          [
            ...wordsToChainedTokens(rightWords, { endWithCall: true }),
            { text: ';', type: 'punctuation' }
          ],
          indent + 1,
          item,
          [leftWords.length, words.length],
          rightStr
        );

        const closeL = decorLine([{ text: '}', type: 'punctuation' }], indent, 'if_close');
        return { lines: [line1, line2, closeL] };
      }
    }

    // Single-line conditional opening a block scope: `if (that compromise) {`
    const condInner = words.slice(1);
    const condExpr =
      condInner.length <= 2
        ? condInner.map((w, idx) => ({
            text: (idx > 0 ? ' ' : '') + cleanAscii(w).toLowerCase(),
            type: idx === 0 ? 'variable' : 'value_ident'
          }))
        : wordsToChainedTokens(condInner, { highlightLastAsValue: true });

    const isBlockKeyword = kw === 'if' || kw === 'while';
    if (isBlockKeyword && ctx.openScopes.length < 2) {
      ctx.openScopes.push('cond');
      return {
        lines: [
          lyricLine(
            [
              { text: `${kw} `, type: 'keyword' },
              { text: '(', type: 'punctuation' },
              ...condExpr,
              { text: ') {', type: 'punctuation' }
            ],
            indent,
            item
          )
        ]
      };
    }

    return {
      lines: [
        lyricLine(
          [
            { text: kw, type: 'keyword' },
            { text: '(', type: 'punctuation' },
            ...condExpr,
            { text: ');', type: 'punctuation' }
          ],
          indent,
          item
        )
      ]
    };
  }

  // 5. "Let ..." / "Make ..." declarations:
  //    "Let yourself go" -> let yourself = go;
  //    "Let us start at the rainbow" -> let us = start.atRainbow();
  if ((lower0 === 'let' || lower0 === 'deja') && words.length >= 3) {
    const subj = toCamelIdent([words[1]]);
    const rest = words.slice(2);
    const rhsTokens =
      rest.length === 1
        ? [{ text: cleanAscii(rest[0]).toLowerCase(), type: 'value_ident' }]
        : rest.length >= 3
          ? [
              { text: cleanAscii(rest[0]).toLowerCase(), type: 'variable' },
              { text: '.', type: 'punctuation' },
              { text: toCamelIdent(rest.slice(1)), type: 'function' },
              { text: '()', type: 'punctuation' }
            ]
          : wordsToChainedTokens(rest, { endWithCall: true });

    return {
      lines: [
        lyricLine(
          [
            { text: 'let ', type: 'keyword' },
            { text: subj, type: 'variable' },
            { text: ' = ', type: 'operator' },
            ...rhsTokens,
            { text: ';', type: 'punctuation' }
          ],
          indent,
          item
        )
      ]
    };
  }

  // 6. Questions ("?" / "？"): `can(you.hear(me.now)) ?` or `query: where.did(you.go);`
  if (raw.endsWith('?') || raw.endsWith('？')) {
    const qTokens = wordsToChainedTokens(words, { endWithCall: false, highlightLastAsValue: true });
    return {
      lines: [
        lyricLine(
          [
            ...qTokens,
            { text: ' ? ', type: 'operator' },
            { text: 'true', type: 'boolean' },
            { text: ';', type: 'punctuation' }
          ],
          indent,
          item
        )
      ]
    };
  }

  // 7. Negations: "No turning back", "Never let it die" -> `!no.turning(back);` / `never.let(it.die);`
  if (/^(no|not|never|nunca|jamas|nada|without|sin)$/i.test(lower0) && words.length >= 2) {
    const rest = words.slice(1);
    return {
      lines: [
        lyricLine(
          [
            { text: '!', type: 'operator' },
            { text: lower0, type: 'keyword' },
            { text: '(', type: 'punctuation' },
            ...wordsToChainedTokens(rest, { highlightLastAsValue: true }),
            { text: ');', type: 'punctuation' }
          ],
          indent,
          item
        )
      ]
    };
  }

  // 8. Identity / State: "I am ...", "You are ...", "Soy ...", "Eres ...", "My heart is ..."
  if (
    (/^(i|you|we|it|my|your|yo|tu|mi)$/i.test(lower0) && /^(am|are|is|was|were|soy|eres|es|estoy)$/i.test(lower1)) ||
    /^(im|youre|were|its|soy|eres|estoy)$/i.test(lower0)
  ) {
    const splitAt = /^(im|youre|were|its|soy|eres|estoy)$/i.test(lower0) ? 1 : 2;
    const lhs = toCamelIdent(words.slice(0, splitAt));
    const rhs = words.slice(splitAt);
    const rhsTokens =
      rhs.length <= 2
        ? wordsToChainedTokens(rhs, { highlightLastAsValue: true })
        : wordsToChainedTokens(rhs, { endWithCall: true });

    return {
      lines: [
        lyricLine(
          [
            { text: 'const ', type: 'keyword' },
            { text: lhs, type: 'variable' },
            { text: ' = ', type: 'operator' },
            ...rhsTokens,
            { text: ';', type: 'punctuation' }
          ],
          indent,
          item
        )
      ]
    };
  }

  // 9. Rich alternating poetic-code expressions for all remaining lines!
  ctx.variant = (ctx.variant + 1) % 5;

  // Short 2-3 word punchy phrase -> `turnAway();` or `yield stay.awake();`
  if (words.length <= 2) {
    const callTokens = wordsToChainedTokens(words, { endWithCall: true });
    return {
      lines: [lyricLine([...callTokens, { text: ';', type: 'punctuation' }], indent, item)]
    };
  }

  // Variant 0: Nested expressive call `you.know(you.didntLose(your.self));`
  if (ctx.variant === 0 && words.length >= 4) {
    const outerSubj = cleanAscii(words[0]).toLowerCase() || 'you';
    const outerVerb = cleanAscii(words[1]).toLowerCase() || 'know';
    const innerTokens = wordsToChainedTokens(words.slice(2), { highlightLastAsValue: true });
    return {
      lines: [
        lyricLine(
          [
            { text: outerSubj, type: 'variable' },
            { text: '.', type: 'punctuation' },
            { text: outerVerb, type: 'function' },
            { text: '(', type: 'punctuation' },
            ...innerTokens,
            { text: ');', type: 'punctuation' }
          ],
          indent,
          item
        )
      ]
    };
  }

  // Variant 1: Soft-open chained expression across two halves (just like `anotherWay.toFeel(what` / `you.do);`)
  if (ctx.variant === 1 && words.length >= 5) {
    const mid = Math.ceil(words.length * 0.6);
    const leftWords = words.slice(0, mid);
    const rightWords = words.slice(mid);
    const leftSubj = toCamelIdent(leftWords.slice(0, 2));
    const leftMethod = toCamelIdent(leftWords.slice(2, Math.max(3, leftWords.length - 1)));
    const bridgeArg = leftWords.length > 3 ? cleanAscii(leftWords[leftWords.length - 1]).toLowerCase() : '';

    const l1Tokens = [
      { text: leftSubj, type: 'variable' },
      { text: '.', type: 'punctuation' },
      { text: leftMethod, type: 'function' },
      { text: '(', type: 'punctuation' }
    ];
    if (bridgeArg) l1Tokens.push({ text: bridgeArg, type: 'value_ident' });

    const l2Tokens = [
      ...wordsToChainedTokens(rightWords, { highlightLastAsValue: true }),
      { text: ');', type: 'punctuation' }
    ];

    return {
      lines: [
        lyricLine(l1Tokens, indent, item, [0, leftWords.length], leftWords.join(' ')),
        lyricLine(l2Tokens, indent + 1, item, [leftWords.length, words.length], rightWords.join(' '))
      ]
    };
  }

  // Variant 2: Property / state binding `pulse.on = "the frequency"` -> without quotes: `pulse.hold(onto.theFrequency);`
  if (ctx.variant === 2) {
    const chainTokens = wordsToChainedTokens(words, { endWithCall: true });
    return {
      lines: [lyricLine([...chainTokens, { text: ';', type: 'punctuation' }], indent, item)]
    };
  }

  // Variant 3: Return / yield on final line of a stanza, or variable assignment
  if (ctx.isLastInStanza) {
    return {
      lines: [
        lyricLine(
          [
            { text: 'return ', type: 'keyword' },
            ...wordsToChainedTokens(words, { endWithCall: true }),
            { text: ';', type: 'punctuation' }
          ],
          indent,
          item
        )
      ]
    };
  }

  // Variant 4: Object-method expression `subj.verb(rest)`
  const chainTokens = wordsToChainedTokens(words, { highlightLastAsValue: true });
  return {
    lines: [lyricLine([...chainTokens, { text: ';', type: 'punctuation' }], indent, item)]
  };
}

/**
 * Main Poetic-Code Compiler.
 * Reinterprets lyrics into expressive, visually compelling programming syntax
 * preserving meaning, sequence, and integrity.
 */
export function transformLyricsToCode(rawLyrics) {
  const rawLines = (rawLyrics || '').split(/\r?\n/);

  const stanzas = [];
  let curStanza = { sectionTitle: null, isChorus: false, items: [] };
  let lineCounter = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const { time, content } = parseLineWithTimestamp(rawLines[i]);

    if (!content) {
      if (curStanza.items.length > 0) {
        stanzas.push(curStanza);
        curStanza = { sectionTitle: null, isChorus: false, items: [] };
      }
      continue;
    }

    const sectionMatch = content.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      if (curStanza.items.length > 0) {
        stanzas.push(curStanza);
      }
      const secTitle = sectionMatch[1].trim();
      curStanza = {
        sectionTitle: secTitle,
        isChorus: /chorus|estribillo|coro|hook|drop|refrain/i.test(secTitle),
        items: []
      };
      continue;
    }

    lineCounter++;
    curStanza.items.push({
      lineIndex: lineCounter,
      text: content,
      time
    });
  }
  if (curStanza.items.length > 0) {
    stanzas.push(curStanza);
  }

  // Group long single blocks cleanly into balanced stanzas of 4 verses
  const balancedStanzas = [];
  for (const st of stanzas) {
    if (st.items.length <= 5) {
      balancedStanzas.push(st);
    } else {
      for (let k = 0; k < st.items.length; k += 4) {
        balancedStanzas.push({
          sectionTitle: k === 0 ? st.sectionTitle : null,
          isChorus: st.isChorus,
          items: st.items.slice(k, k + 4)
        });
      }
    }
  }

  const blocks = balancedStanzas.map((st, bIdx) => {
    const blockLines = [];
    const openScopes = [];

    // Optional clean stanza scope header (only when sectionTitle exists or chorus or stanza > 1)
    const secName = st.sectionTitle ? toCamelIdent(st.sectionTitle.split(/\s+/), `seq${bIdx + 1}`) : null;
    if (st.isChorus) {
      blockLines.push(
        decorLine(
          [
            { text: 'async function ', type: 'keyword' },
            { text: secName || 'chorus', type: 'function' },
            { text: '(', type: 'punctuation' },
            { text: 'pulse', type: 'variable' },
            { text: ') {', type: 'punctuation' }
          ],
          0,
          'fn_open'
        )
      );
      openScopes.push('fn');
    } else if (secName && bIdx > 0) {
      blockLines.push(
        decorLine([{ text: `// ${st.sectionTitle}`, type: 'comment' }], 0, 'section_comment')
      );
    }

    const ctx = {
      openScopes,
      variant: bIdx % 5,
      isLastInStanza: false
    };

    st.items.forEach((item, idx) => {
      ctx.isLastInStanza = idx === st.items.length - 1;
      const compiled = expressLyricAsPoeticCode(item, ctx);
      for (const ln of compiled.lines) {
        blockLines.push(ln);
      }
    });

    while (openScopes.length > 0) {
      openScopes.pop();
      blockLines.push(decorLine([{ text: '}', type: 'punctuation' }], openScopes.length, 'scope_close'));
    }

    return {
      id: `block_${bIdx}`,
      sectionName: st.sectionTitle || `stanza_${bIdx + 1}`,
      isChorus: st.isChorus,
      lines: blockLines
    };
  });

  const allLines = [];
  for (const blk of blocks) {
    for (const ln of blk.lines) {
      allLines.push({ ...ln, blockId: blk.id, isChorus: blk.isChorus });
    }
  }

  const codeText = blocks.map((b) => b.lines.map((l) => l.text).join('\n')).join('\n\n');

  return {
    blocks,
    lines: allLines,
    codeText
  };
}

/**
 * Filter and shift aligned lyric lines (and individual words) into a selected fragment [fragStart, fragEnd].
 * Preserves original global timestamps untouched and computes:
 *   tiempoRelativo = timestampGlobal - fragStart
 * Keeps initial silence when the first word begins after fragStart, and slices mid-verse
 * cleanly at the word level when a fragment begins/ends inside a line.
 */
export function sliceAlignmentsForFragment(sourceLines, fragStart, fragEnd) {
  if (!Array.isArray(sourceLines) || sourceLines.length === 0) {
    return { lyricsText: '', alignments: [] };
  }
  const fragDur = Math.max(0.5, fragEnd - fragStart);
  const inWindow = sourceLines.filter((ln) => {
    if (typeof ln.startTime !== 'number') return false;
    const end = typeof ln.endTime === 'number' ? ln.endTime : ln.startTime + 2.5;
    return end > fragStart + 0.06 && ln.startTime <= fragEnd - 0.04;
  });

  const alignments = [];
  const lyricStrings = [];

  inWindow.forEach((ln) => {
    const rawLineText = (ln.text || ln.sourceLyric || '').trim();
    if (!rawLineText) return;

    const lineGlobalStart = ln.startTime;
    const lineGlobalEnd = typeof ln.endTime === 'number' ? ln.endTime : lineGlobalStart + 2.5;

    // Ensure every overlapping line has global per-word timestamps so mid-verse cuts work accurately
    const globalWords = (Array.isArray(ln.words) && ln.words.length > 0)
      ? ln.words
      : resolveWordTimingsForVerse(rawLineText, lineGlobalStart, lineGlobalEnd, null);

    // Filter words strictly belonging to [fragStart, fragEnd]
    const keptWords = [];
    for (const w of globalWords) {
      const wStart = w.start;
      const wEnd = typeof w.end === 'number' ? w.end : wStart + 0.25;
      // Include if word starts inside [fragStart, fragEnd] or is actively mid-utterance past fragStart
      const startsInside = wStart >= fragStart - 0.03 && wStart <= fragEnd - 0.03;
      const spansStart = wStart < fragStart && wEnd > fragStart + 0.12;
      if (!startsInside && !spansStart) continue;

      const relWStart = Number(Math.max(0, wStart - fragStart).toFixed(3));
      const relWEnd = Number(Math.max(relWStart + 0.04, Math.min(fragDur, wEnd - fragStart)).toFixed(3));
      keptWords.push({
        word: w.word,
        start: relWStart,
        end: relWEnd,
        globalStart: wStart,
        globalEnd: wEnd,
        matched: Boolean(w.matched)
      });
    }

    if (keptWords.length === 0) return;

    const fragmentLineText = keptWords.map((w) => w.word).join(' ').trim();
    const relStart = keptWords[0].start;
    const relEnd = Number(Math.max(relStart + 0.12, keptWords[keptWords.length - 1].end).toFixed(3));

    lyricStrings.push(fragmentLineText);
    alignments.push({
      lyricIndex: lyricStrings.length,
      globalLyricIndex: ln.lyricIndex ?? null,
      sourceLyric: fragmentLineText,
      startTime: relStart,
      endTime: relEnd,
      globalStartTime: keptWords[0].globalStart,
      globalEndTime: keptWords[keptWords.length - 1].globalEnd,
      confidence: ln.confidence ?? 1.0,
      status: ln.status || 'aligned',
      words: keptWords
    });
  });

  return {
    lyricsText: lyricStrings.join('\n'),
    alignments
  };
}

/**
 * Extract the exact ordered lyric phrases with their 1-based lyricIndex
 * matching transformLyricsToCode's lineIndex assignment for Forced Alignment.
 */
export function extractLyricLinesForAlignment(rawLyrics) {
  const rawLines = (rawLyrics || '').split(/\r?\n/);
  const result = [];
  let lineCounter = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const { time, content } = parseLineWithTimestamp(rawLines[i]);
    if (!content) continue;
    if (/^\[([^\]]+)\]$/.test(content)) continue;
    lineCounter++;
    result.push({
      lyricIndex: lineCounter,
      text: content,
      lrcTime: time
    });
  }
  return result;
}

/**
 * Re-tokenize manually edited code text while preserving role ('lyric' vs 'code_decor'),
 * lineIndex, sourceLyric, lyricPart, wordRange, and timestamps.
 */
export function tokenizeEditedCode(codeText, previousCompiled = null) {
  const rawBlocks = (codeText || '').split(/\n\s*\n/);
  const blocks = [];
  const allLines = [];

  const prevLines = previousCompiled?.lines || [];
  const prevByText = new Map();
  for (const pl of prevLines) {
    const key = pl.text.trim();
    if (!prevByText.has(key)) prevByText.set(key, []);
    prevByText.get(key).push(pl);
  }
  const usedCounts = new Map();

  const KEYWORDS = new Set([
    'const', 'let', 'var', 'class', 'constructor', 'this', 'function', 'async', 'await',
    'if', 'else', 'while', 'for', 'of', 'in', 'return', 'yield', 'export', 'import',
    'from', 'new', 'try', 'catch', 'break', 'continue', 'so', 'entonces', 'then',
    'when', 'until', 'no', 'not', 'never', 'nunca', 'without', 'sin'
  ]);
  const BOOLEANS = new Set(['true', 'false', 'null', 'undefined']);
  const TYPES = new Set(['signal', 'pulse', 'stream', 'memory', 'self', 'you', 'us', 'console', 'Promise']);

  let lineCursor = 0;
  let inferredLyricCounter = 0;

  rawBlocks.forEach((rawBlk, bIdx) => {
    const rawLines = rawBlk.split(/\r?\n/).filter((l, idx, arr) => !(idx === arr.length - 1 && l === ''));
    if (rawLines.length === 0) return;

    const isChorus = /chorus|estribillo|pulse/i.test(rawBlk);
    const blk = {
      id: `block_${bIdx}`,
      sectionName: `block_${bIdx + 1}`,
      isChorus,
      lines: []
    };

    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      const idxUsed = usedCounts.get(trimmed) || 0;
      const matchedList = prevByText.get(trimmed);
      let prevMeta = matchedList && matchedList[idxUsed] ? matchedList[idxUsed] : null;
      if (matchedList) usedCounts.set(trimmed, idxUsed + 1);
      if (!prevMeta && prevLines[lineCursor] && prevLines[lineCursor].text.trim() === trimmed) {
        prevMeta = prevLines[lineCursor];
      }

      const isPureBrace = /^[}\]);]+$/.test(trimmed);
      const isLineComment = /^\/\//.test(trimmed);
      const isDecorHeader = /^(export\s+)?(async\s+)?function\s+/.test(trimmed);
      const role = prevMeta?.role || (isPureBrace || isLineComment || isDecorHeader ? 'code_decor' : 'lyric');

      if (role === 'lyric' && !prevMeta?.lineIndex) inferredLyricCounter++;

      const tokens = tokenizeSingleLine(rawLine, KEYWORDS, BOOLEANS, TYPES);
      const lineObj = {
        tokens,
        text: rawLine,
        blockId: blk.id,
        isChorus,
        role,
        sourceLyric: prevMeta?.sourceLyric ?? trimmed,
        lyricPart: prevMeta?.lyricPart ?? trimmed,
        wordRange: prevMeta?.wordRange ?? null,
        lineIndex: role === 'lyric' ? (prevMeta?.lineIndex ?? inferredLyricCounter) : null,
        time: prevMeta?.time ?? null,
        kind: role === 'code_decor' ? 'code_decor' : 'lyric'
      };
      blk.lines.push(lineObj);
      allLines.push(lineObj);
      lineCursor++;
    }

    blocks.push(blk);
  });

  return { blocks, lines: allLines, codeText };
}

function tokenizeSingleLine(line, KEYWORDS, BOOLEANS, TYPES) {
  const tokens = [];
  let i = 0;

  while (i < line.length) {
    if (/\s/.test(line[i])) {
      let j = i;
      while (j < line.length && /\s/.test(line[j])) j++;
      tokens.push({ text: line.slice(i, j), type: 'whitespace' });
      i = j;
      continue;
    }

    if (line[i] === '/' && line[i + 1] === '/') {
      tokens.push({ text: line.slice(i), type: 'comment' });
      break;
    }

    if (line[i] === '/' && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2);
      const sliceEnd = end === -1 ? line.length : end + 2;
      tokens.push({ text: line.slice(i, sliceEnd), type: 'comment' });
      i = sliceEnd;
      continue;
    }

    if (line[i] === '"' || line[i] === "'" || line[i] === '`') {
      const quote = line[i];
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      tokens.push({ text: line.slice(i, j), type: 'string' });
      i = j;
      continue;
    }

    if (/\d/.test(line[i])) {
      let j = i;
      while (j < line.length && /[\d.]/.test(line[j])) j++;
      tokens.push({ text: line.slice(i, j), type: 'number' });
      i = j;
      continue;
    }

    if (/[\p{L}_$]/u.test(line[i])) {
      let j = i;
      while (j < line.length && /[\p{L}\p{N}_$]/u.test(line[j])) j++;
      const word = line.slice(i, j);
      let type = 'variable';
      if (KEYWORDS.has(word)) type = 'keyword';
      else if (BOOLEANS.has(word)) type = 'boolean';
      else if (TYPES.has(word)) type = 'type';
      else if (/^[A-Z]/.test(word)) type = 'type';
      else if (line[j] === '(') type = 'function';
      tokens.push({ text: word, type });
      i = j;
      continue;
    }

    const opMatch = line.slice(i).match(/^(===|!==|=>|&&|\|\||==|!=|<=|>=|[=+\-*/<>!&|?:])/);
    if (opMatch) {
      tokens.push({ text: opMatch[0], type: 'operator' });
      i += opMatch[0].length;
      continue;
    }

    tokens.push({ text: line[i], type: 'punctuation' });
    i++;
  }

  return tokens;
}

/**
 * Regularize noisy DTW/VAD word intervals inside a verse [vStart, vEnd] so:
 *  - Exact phrase onset (vStart), end (vEnd), and genuine vocal breaths (>= 0.72s) are preserved.
 *  - Short noisy Whisper DTW micro-spikes (e.g. 40ms word followed by 600ms freeze)
 *    are smoothed with character-proportional cadence so the cursor glides continuously.
 */
function regularizeWordTimingsInVerse(words, vStart, vEnd) {
  if (!Array.isArray(words) || words.length === 0) return [];
  if (words.length === 1) {
    const ws = Math.max(vStart, Math.min(vEnd - 0.08, words[0].start));
    const we = Math.max(ws + 0.08, Math.min(vEnd, words[0].end));
    return [{ ...words[0], start: ws, end: we }];
  }

  const PAUSE_SPLIT_SEC = 0.72;
  const runs = [];
  let curRun = [words[0]];
  for (let i = 1; i < words.length; i++) {
    const gap = words[i].start - words[i - 1].end;
    if (gap >= PAUSE_SPLIT_SEC) {
      runs.push(curRun);
      curRun = [words[i]];
    } else {
      curRun.push(words[i]);
    }
  }
  runs.push(curRun);

  const out = [];
  for (let rIdx = 0; rIdx < runs.length; rIdx++) {
    const run = runs[rIdx];
    const runStart = rIdx === 0 ? vStart : Math.max(vStart, run[0].start);
    const nextRunStart = rIdx + 1 < runs.length ? runs[rIdx + 1][0].start : vEnd;
    const rawRunEnd = run[run.length - 1].end;
    const runEnd = Math.max(
      runStart + 0.06 * run.length,
      Math.min(vEnd, rIdx + 1 < runs.length ? Math.min(rawRunEnd, nextRunStart - 0.04) : Math.max(rawRunEnd, vEnd))
    );
    const span = Math.max(0.08 * run.length, runEnd - runStart);

    // Character-proportional target durations across this continuous vocal run
    const weights = run.map((w) => Math.max(2, cleanAscii(w.word).length + 1));
    const wSum = weights.reduce((a, b) => a + b, 0) || 1;

    // Proportional boundaries + blend with acoustic anchors (35% acoustic + 65% fluid cadence)
    const propBounds = [runStart];
    let acc = 0;
    for (let i = 0; i < run.length; i++) {
      acc += weights[i];
      propBounds.push(runStart + (acc / wSum) * span);
    }

    const blendedBounds = [runStart];
    const ACOUSTIC_BLEND = 0.55;
    for (let i = 1; i < run.length; i++) {
      const acousticMid = (run[i - 1].end + run[i].start) * 0.5;
      const propMid = propBounds[i];
      const blended = ACOUSTIC_BLEND * acousticMid + (1 - ACOUSTIC_BLEND) * propMid;
      blendedBounds.push(blended);
    }
    blendedBounds.push(runEnd);

    // Enforce smooth minimum/maximum speed bounds so no word pops instantaneously or freezes
    const minSliceUnit = Math.min(0.032, (span * 0.45) / wSum);
    for (let i = 1; i < run.length; i++) {
      const minBound = blendedBounds[i - 1] + weights[i - 1] * minSliceUnit;
      const maxBound = runEnd - (wSum - weights.slice(0, i).reduce((a, b) => a + b, 0)) * minSliceUnit;
      blendedBounds[i] = Math.max(minBound, Math.min(maxBound, blendedBounds[i]));
    }

    for (let i = 0; i < run.length; i++) {
      out.push({
        ...run[i],
        start: Number(blendedBounds[i].toFixed(3)),
        end: Number(blendedBounds[i + 1].toFixed(3))
      });
    }
  }
  return out;
}

/**
 * Derive explicit word-level [start, end] timings for a full verse.
 */
function resolveWordTimingsForVerse(fullLyricText, startTime, endTime, alignedWords = null) {
  const rawWords = splitLyricWords(fullLyricText || '');
  if (rawWords.length === 0) return [];

  if (Array.isArray(alignedWords) && alignedWords.length > 0) {
    const out = [];
    for (let i = 0; i < rawWords.length; i++) {
      const aw = alignedWords[i];
      if (aw && typeof aw.start === 'number') {
        const ws = Math.max(startTime, Math.min(endTime - 0.04, aw.start));
        const we = Math.max(ws + 0.04, Math.min(endTime, aw.end ?? ws + 0.25));
        out.push({ word: rawWords[i], start: ws, end: we, matched: Boolean(aw.matched) });
      } else {
        const prevEnd = out.length > 0 ? out[out.length - 1].end : startTime;
        const remCount = rawWords.length - i;
        const remDur = Math.max(0.08, endTime - prevEnd);
        const slot = remDur / remCount;
        out.push({
          word: rawWords[i],
          start: prevEnd,
          end: Math.min(endTime, prevEnd + slot),
          matched: false
        });
      }
    }
    return regularizeWordTimingsInVerse(out, startTime, endTime);
  }

  const span = Math.max(0.15, endTime - startTime);
  const weights = rawWords.map((w) => {
    const len = cleanAscii(w).length;
    return Math.max(2, CJK_CHAR_RE.test(w) ? len * 2 : len);
  });
  const wSum = weights.reduce((a, b) => a + b, 0) || 1;
  const out = [];
  let acc = 0;
  for (let i = 0; i < rawWords.length; i++) {
    const ws = startTime + (acc / wSum) * span;
    acc += weights[i];
    const we = Math.max(ws + 0.05, startTime + (acc / wSum) * span);
    out.push({ word: rawWords[i], start: ws, end: Math.min(endTime, we), matched: false });
  }
  return out;
}

const VOWEL_RE = /^[aeiouáéíóúüàèìòùâêîôûäëïö]$/i;
const SONORANT_RE = /^[lrmnñsz]$/i;

function sampleVocalEnergyAt(audioAnalysis, t) {
  const frames = audioAnalysis?.frames;
  if (!Array.isArray(frames) || frames.length === 0) return null;
  const fps = audioAnalysis.fps || 30;
  const idx = Math.max(0, Math.min(frames.length - 1, t * fps));
  const i0 = Math.floor(idx);
  const i1 = Math.min(frames.length - 1, i0 + 1);
  const frac = idx - i0;
  const f0 = frames[i0];
  const f1 = frames[i1];
  const rms = (f0?.rms || 0) + ((f1?.rms || 0) - (f0?.rms || 0)) * frac;
  const mid = (f0?.mid || 0) + ((f1?.mid || 0) - (f0?.mid || 0)) * frac;
  return rms * 0.45 + mid * 0.55;
}

function classifyPhoneticCharWeight(ch, prevCh, nextCh, span) {
  if (!ch || /[\s.,;:!?(){}[\]"'`=+\-*/&|、。！？…]/.test(ch)) return 0.60;
  if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(ch)) return 1.24; // Kanji/Hanzi carry multi-mora readings
  if (/[\u3040-\u30ff\uac00-\ud7af]/.test(ch)) return 1.06; // Japanese Kana & Hangul syllables
  if (VOWEL_RE.test(ch)) {
    const sustainedBoost = span > 0.35 ? Math.min(0.28, (span - 0.35) * 0.22) : 0;
    const isDiphthong = VOWEL_RE.test(prevCh || '') || VOWEL_RE.test(nextCh || '');
    return (isDiphthong ? 1.18 : 1.36) + sustainedBoost;
  }
  if (ch === 'y' || ch === 'Y') return 1.12;
  if (SONORANT_RE.test(ch)) return 0.92;
  return 0.72;
}

/**
 * Distribute a contiguous character range [cFrom .. cTo] smoothly over [tStart .. tEnd].
 * Uses vowel/syllable cadence + real audio vocal energy when available while staying
 * strictly monotonic and phase-locked inside [tStart, tEnd].
 */
function fillCharSpan(charStartTimes, charEndTimes, cFrom, cTo, tStart, tEnd, seed = 0, organic = true, spanText = '', audioAnalysis = null) {
  if (cTo < cFrom) return;
  const n = cTo - cFrom + 1;
  const safeStart = Math.max(0, tStart);
  const safeEnd = Math.max(safeStart + 0.008 * n, tEnd);
  const span = safeEnd - safeStart;

  if (n === 1) {
    charStartTimes[cFrom] = safeStart;
    charEndTimes[cFrom] = safeEnd;
    return;
  }

  let eVals = null;
  let meanE = 0;
  if (organic && span >= 0.14 && Array.isArray(audioAnalysis?.frames) && audioAnalysis.frames.length > 0) {
    eVals = new Array(n);
    let sumE = 0;
    for (let i = 0; i < n; i++) {
      const e = sampleVocalEnergyAt(audioAnalysis, safeStart + ((i + 0.5) / n) * span) ?? 0;
      eVals[i] = e;
      sumE += e;
    }
    meanE = sumE / n;
  }

  const weights = new Array(n);
  let totalW = 0;
  for (let i = 0; i < n; i++) {
    const norm = (i + 0.5) / n;
    const bell = organic ? 1.0 - 0.10 * Math.sin(norm * Math.PI) : 1.0;
    const micro = organic ? 0.94 + 0.12 * Math.abs(Math.sin((seed + 1) * 9.7 + i * 2.9)) : 1.0;
    const phonetic = organic && spanText
      ? classifyPhoneticCharWeight(spanText[i], spanText[i - 1], spanText[i + 1], span)
      : 1.0;
    let energyFactor = 1.0;
    if (eVals) {
      const rel = Math.max(-0.32, Math.min(0.45, (eVals[i] - meanE) / Math.max(0.025, meanE)));
      energyFactor = 1.0 + rel * 0.48;
    }
    const w = Math.max(0.42, bell * micro * phonetic * energyFactor);
    weights[i] = w;
    totalW += w;
  }

  let acc = 0;
  for (let i = 0; i < n; i++) {
    const idx = cFrom + i;
    const cs = safeStart + (acc / totalW) * span;
    acc += weights[i];
    const ce = i === n - 1 ? safeEnd : safeStart + (acc / totalW) * span;
    charStartTimes[idx] = cs;
    charEndTimes[idx] = Math.max(cs + 0.002, ce);
  }
}

const SYMBOLIC_WORD_TOKENS = {
  and: '&&',
  y: '&&',
  or: '||',
  o: '||',
  not: '!',
  no: '!',
  never: '!',
  nunca: '!',
  if: 'if',
  si: 'if',
  so: 'so',
  then: '=>'
};

function extractCodeAtoms(visibleChars) {
  const atoms = [];
  let i = 0;
  const N = visibleChars.length;

  while (i < N) {
    const ch2 = visibleChars.slice(i, i + 2);
    if (ch2 === '&&' || ch2 === '||' || ch2 === '=>') {
      atoms.push({ raw: ch2, norm: '', sym: ch2, cStart: i, cEnd: i + 1 });
      i += 2;
      continue;
    }
    if (visibleChars[i] === '!') {
      atoms.push({ raw: '!', norm: '', sym: '!', cStart: i, cEnd: i });
      i += 1;
      continue;
    }

    const ascii = cleanAscii(visibleChars[i]);
    if (!ascii) {
      i += 1;
      continue;
    }

    const cStart = i;
    let raw = visibleChars[i];
    let norm = ascii.toLowerCase();
    let prevWasLower = /^[a-z]$/.test(ascii);
    i += 1;

    while (i < N) {
      const ch = visibleChars[i];
      if ((ch === '\'' || ch === '’') && i + 1 < N && cleanAscii(visibleChars[i + 1])) {
        raw += ch;
        i += 1;
        continue;
      }
      const nextAscii = cleanAscii(ch);
      if (!nextAscii) break;
      const isUpper = /^[A-Z]$/.test(nextAscii);
      if (prevWasLower && isUpper) break; // camelCase boundary (e.g. el|Silencio, no|Hay)
      raw += ch;
      norm += nextAscii.toLowerCase();
      prevWasLower = /^[a-z]$/.test(nextAscii);
      i += 1;
    }

    atoms.push({ raw, norm, sym: null, cStart, cEnd: i - 1 });
  }

  return atoms;
}

/**
 * Map acoustic word timings [w_0 .. w_{k-1}] onto the characters of
 * expressive poetic-code syntax so:
 *  - Every sung word animates progressively across its real [wStart, wEnd] interval (never all at once).
 *  - Structural prefixes & inter-word connectors fill natural intervals between words
 *    without ever revealing the upcoming sung word ahead of its vocal onset.
 *  - Rapid passages automatically accelerate and prolonged words stretch smoothly.
 */
function buildCharTimingsForLine(line, lineIdx, startTime, typeDuration, wordTimings = null, speedMultiplier = 1.0, audioAnalysis = null) {
  const text = line.text;
  const leadingSpaces = text.length - text.trimStart().length;
  const visibleChars = text.slice(leadingSpaces);
  const count = visibleChars.length;
  if (count === 0) return { leadingSpaces, charTimes: [], charStartTimes: [] };

  const endTime = startTime + Math.max(0.06, typeDuration);
  const scale = Math.abs(speedMultiplier - 1.0) > 0.015 ? 1 / Math.max(0.45, speedMultiplier) : 1.0;
  const mapTime = (rawT) => startTime + (rawT - startTime) * scale;

  if (line.role === 'lyric' && Array.isArray(wordTimings) && wordTimings.length > 0) {
    // Build stripped alphanumeric map of visibleChars -> original char index (fallback)
    // and camelCase/symbol atom list (primary boundary-safe matcher)
    const strippedChars = [];
    const origIdx = [];
    const charToStrippedPos = new Int32Array(count).fill(-1);
    for (let c = 0; c < count; c++) {
      const ascii = cleanAscii(visibleChars[c]).toLowerCase();
      if (ascii) {
        charToStrippedPos[c] = strippedChars.length;
        for (const ch of ascii) {
          strippedChars.push(ch);
          origIdx.push(c);
        }
      }
    }
    const strippedStr = strippedChars.join('');
    const atoms = extractCodeAtoms(visibleChars);

    const charStartTimes = new Array(count).fill(null);
    const charTimes = new Array(count).fill(null);

    // Phase 1: Locate character spans [cStart .. cEnd] at real word/camelCase boundaries
    // so short words like "si", "y", "el", "en" never mis-match inside other identifiers.
    const matchedSpans = [];
    let atomCursor = 0;
    let sCursor = 0;
    let charCursor = 0;

    const advanceToCharEnd = (cEnd) => {
      charCursor = cEnd + 1;
      while (atomCursor < atoms.length && atoms[atomCursor].cStart <= cEnd) {
        atomCursor++;
      }
      for (let c = cEnd; c >= 0; c--) {
        if (charToStrippedPos[c] >= 0) {
          const pos = charToStrippedPos[c] + cleanAscii(visibleChars[c]).length;
          if (pos > sCursor) sCursor = pos;
          break;
        }
      }
    };

    for (let wIdx = 0; wIdx < wordTimings.length; wIdx++) {
      const wt = wordTimings[wIdx];
      const normW = cleanAscii(wt.word).toLowerCase();
      const rawStart = mapTime(wt.start);
      const rawEnd = mapTime(wt.end);
      const wStart = Math.max(startTime, Math.min(endTime - 0.03, rawStart));
      const wEnd = Math.max(wStart + 0.03, Math.min(endTime, rawEnd));

      if (!normW) continue;

      const sym = SYMBOLIC_WORD_TOKENS[normW] || null;
      let exactK = -1;
      let compoundK = -1;
      let symK = -1;

      for (let k = atomCursor; k < atoms.length; k++) {
        const at = atoms[k];
        if (exactK === -1 && at.norm === normW) {
          exactK = k;
        }
        if (compoundK === -1 && k + 1 < atoms.length && at.norm && atoms[k + 1].norm && (at.norm + atoms[k + 1].norm) === normW) {
          compoundK = k;
        }
        if (sym && symK === -1 && (at.sym === sym || at.norm === sym)) {
          symK = k;
        }
        if (exactK !== -1 && symK === -1) break;
      }

      if (sym && symK !== -1 && (exactK === -1 || symK < exactK - 2)) {
        const at = atoms[symK];
        matchedSpans.push({ cStart: at.cStart, cEnd: at.cEnd, wStart, wEnd });
        advanceToCharEnd(at.cEnd);
      } else if (exactK !== -1) {
        const at = atoms[exactK];
        matchedSpans.push({ cStart: at.cStart, cEnd: at.cEnd, wStart, wEnd });
        advanceToCharEnd(at.cEnd);
      } else if (compoundK !== -1) {
        const cStart = atoms[compoundK].cStart;
        const cEnd = atoms[compoundK + 1].cEnd;
        matchedSpans.push({ cStart, cEnd, wStart, wEnd });
        advanceToCharEnd(cEnd);
      } else if (normW.length >= 3 || CJK_CHAR_RE.test(normW)) {
        const foundPos = strippedStr.indexOf(normW, sCursor);
        if (foundPos !== -1) {
          const sEnd = foundPos + normW.length;
          const cStart = origIdx[foundPos];
          const cEnd = origIdx[sEnd - 1];
          matchedSpans.push({ cStart, cEnd, wStart, wEnd });
          advanceToCharEnd(cEnd);
        }
      }
    }

    if (matchedSpans.length === 0) {
      // Fallback: smooth progressive typing across the whole line window
      fillCharSpan(charStartTimes, charTimes, 0, count - 1, startTime, endTime, lineIdx, true, visibleChars, audioAnalysis);
      return { leadingSpaces, charTimes, charStartTimes };
    }

    // Ensure matched word intervals are monotonic without cumulatively squeezing trailing words
    for (let m = 0; m < matchedSpans.length; m++) {
      const sp = matchedSpans[m];
      const prevEnd = m === 0 ? startTime : matchedSpans[m - 1].wEnd;
      const prefixChars = m === 0 ? sp.cStart : sp.cStart - (matchedSpans[m - 1].cEnd + 1);
      const minConnectorBudget = prefixChars > 0 ? Math.min(0.035, prefixChars * 0.008) : 0;
      const remWords = matchedSpans.length - m;
      const maxAllowStart = Math.max(prevEnd, endTime - remWords * 0.045);
      const safeStart = Math.max(prevEnd + Math.min(minConnectorBudget, Math.max(0, maxAllowStart - prevEnd) * 0.35), Math.min(maxAllowStart, sp.wStart));
      const safeEnd = Math.max(safeStart + 0.035, Math.min(endTime - (remWords - 1) * 0.035, sp.wEnd));
      sp.wStart = safeStart;
      sp.wEnd = Math.max(safeStart + 0.03, safeEnd);
    }

    // Phase 2: Fill words + opening prefixes + natural inter-word gaps + closing suffix
    for (let m = 0; m < matchedSpans.length; m++) {
      const sp = matchedSpans[m];
      const prevEndChar = m === 0 ? -1 : matchedSpans[m - 1].cEnd;
      const gapFrom = prevEndChar + 1;
      const gapTo = sp.cStart - 1;
      const wordText = visibleChars.slice(sp.cStart, sp.cEnd + 1);

      if (m === 0 && gapTo >= gapFrom) {
        // Opening structural prefix (e.g. `const `, `if (`): use micro-pause before w_0 if available,
        // otherwise keep stroke crisp so the first sung word enters smoothly without lag.
        const firstWordDur = Math.max(0.06, sp.wEnd - sp.wStart);
        const prefixCount = gapTo - gapFrom + 1;
        const gapBeforeFirst = sp.wStart - startTime;
        if (gapBeforeFirst >= 0.045) {
          const leadWin = Math.min(gapBeforeFirst, Math.max(0.035, Math.min(0.24, prefixCount * 0.032)));
          fillCharSpan(charStartTimes, charTimes, gapFrom, gapTo, sp.wStart - leadWin, sp.wStart, lineIdx + m, false);
          fillCharSpan(charStartTimes, charTimes, sp.cStart, sp.cEnd, sp.wStart, sp.wEnd, lineIdx + m + 3, true, wordText, audioAnalysis);
        } else {
          const prefixDur = Math.min(firstWordDur * 0.24, Math.max(0.025, prefixCount * 0.011));
          const wordStartAfterPrefix = Math.min(sp.wEnd - 0.025, sp.wStart + prefixDur);
          fillCharSpan(charStartTimes, charTimes, gapFrom, gapTo, sp.wStart, wordStartAfterPrefix, lineIdx + m, false);
          fillCharSpan(charStartTimes, charTimes, sp.cStart, sp.cEnd, wordStartAfterPrefix, sp.wEnd, lineIdx + m + 3, true, wordText, audioAnalysis);
        }
      } else {
        if (gapTo >= gapFrom) {
          const prevEndTime = matchedSpans[m - 1].wEnd;
          const gapDur = Math.max(0.01, sp.wStart - prevEndTime);
          if (gapDur <= 0.16) {
            // Tight flow between adjacent words: weave connector smoothly across the gap
            fillCharSpan(charStartTimes, charTimes, gapFrom, gapTo, prevEndTime, sp.wStart, lineIdx + m, false);
          } else {
            // Micro-pause or long breath: snap closing punctuation after prev word, then
            // anticipate opening syntax briefly ahead of w_m so lyrics start cleanly on beat
            const gapChars = visibleChars.slice(gapFrom, gapTo + 1);
            const splitRel = gapChars.search(/[\s.(]/);
            const closeEnd = splitRel > 0 ? gapFrom + splitRel - 1 : gapFrom - 1;
            const prepStart = closeEnd + 1;
            let afterCloseTime = prevEndTime;
            if (closeEnd >= gapFrom) {
              const closeWin = Math.min(0.08, Math.max(0.02, (closeEnd - gapFrom + 1) * 0.025), gapDur * 0.28);
              afterCloseTime = Math.min(sp.wStart - 0.02, prevEndTime + closeWin);
              fillCharSpan(charStartTimes, charTimes, gapFrom, closeEnd, prevEndTime, afterCloseTime, lineIdx + m, false);
            }
            if (gapTo >= prepStart) {
              const prepCount = gapTo - prepStart + 1;
              const remGap = Math.max(0.02, sp.wStart - afterCloseTime);
              const prepWin = Math.min(remGap, Math.max(0.04, Math.min(0.22, prepCount * 0.034)));
              fillCharSpan(
                charStartTimes,
                charTimes,
                prepStart,
                gapTo,
                Math.max(afterCloseTime, sp.wStart - prepWin),
                sp.wStart,
                lineIdx + m + 7,
                false
              );
            }
          }
        }
        // Reveal the word's own characters with vowel/syllable + audio-energy cadence across [wStart, wEnd]
        fillCharSpan(charStartTimes, charTimes, sp.cStart, sp.cEnd, sp.wStart, sp.wEnd, lineIdx + m + 3, true, wordText, audioAnalysis);
      }
    }

    // Trailing syntax (`);`, ` {`, `;`) after the last sung word
    const lastSpan = matchedSpans[matchedSpans.length - 1];
    if (lastSpan.cEnd < count - 1) {
      const tailFrom = lastSpan.cEnd + 1;
      const tailCount = count - tailFrom;
      const tailTargetEnd = Math.min(endTime, Math.max(lastSpan.wEnd + 0.04, lastSpan.wEnd + Math.min(0.24, tailCount * 0.038)));
      fillCharSpan(charStartTimes, charTimes, tailFrom, count - 1, lastSpan.wEnd, tailTargetEnd, lineIdx + 99, false);
    }

    // Final monotonicity safety guarantee
    let lastEnd = startTime;
    for (let c = 0; c < count; c++) {
      if (charTimes[c] === null) {
        charStartTimes[c] = lastEnd;
        charTimes[c] = Math.min(endTime, lastEnd + 0.01);
      }
      if (charStartTimes[c] < lastEnd) charStartTimes[c] = lastEnd;
      if (charTimes[c] <= charStartTimes[c]) charTimes[c] = charStartTimes[c] + 0.002;
      lastEnd = charTimes[c];
    }

    return { leadingSpaces, charTimes, charStartTimes };
  }

  // Decorative code lines: crisp, rhythmic progressive typing across their structural slot
  const charStartTimes = new Array(count).fill(0);
  const charTimes = new Array(count).fill(0);
  fillCharSpan(charStartTimes, charTimes, 0, count - 1, startTime, endTime, lineIdx, false, visibleChars, null);
  return { leadingSpaces, charTimes, charStartTimes };
}

/**
 * Build synchronized timeline separating lyric vocal anchors from decorative code lines.
 */
export function buildCodeTimeline(compiledCode, durationSeconds, audioAnalysis = null, options = {}) {
  const { typingSpeedMultiplier = 1.0, lineAlignments = null } = options;
  const blocks = compiledCode.blocks || [];
  if (blocks.length === 0) return { blocks: [], lines: [], duration: durationSeconds };

  const safeDuration = Math.max(2, durationSeconds);
  const flatLines = [];
  blocks.forEach((blk, bIdx) => {
    blk.lines.forEach((ln, lIdx) => {
      flatLines.push({
        ...ln,
        blockIndex: bIdx,
        lineInBlock: lIdx,
        blockLineCount: blk.lines.length
      });
    });
  });

  if (flatLines.length === 0) return { blocks: [], lines: [], duration: safeDuration };

  const alignByLyricIdx = new Map();
  if (Array.isArray(lineAlignments)) {
    for (const al of lineAlignments) {
      if (typeof al.lyricIndex === 'number') {
        alignByLyricIdx.set(al.lyricIndex, al);
      }
    }
  }

  const hasForcedAlignment = alignByLyricIdx.size > 0;
  const lyricOnlyAll = flatLines.filter((l) => l.role === 'lyric');
  const timedLines = lyricOnlyAll.filter((l) => typeof l.time === 'number' && !Number.isNaN(l.time));
  const useExplicitTimes = !hasForcedAlignment && timedLines.length >= Math.max(2, Math.floor(lyricOnlyAll.length * 0.3));

  const timelineLines = flatLines.map((ln, idx) => ({ ...ln, globalIndex: idx }));

  if (hasForcedAlignment) {
    const byVerse = new Map();
    timelineLines.forEach((ln) => {
      if (ln.role === 'lyric' && typeof ln.lineIndex === 'number' && alignByLyricIdx.has(ln.lineIndex)) {
        if (!byVerse.has(ln.lineIndex)) byVerse.set(ln.lineIndex, []);
        byVerse.get(ln.lineIndex).push(ln);
      }
    });

    for (const [lIdx, verseLines] of byVerse.entries()) {
      const al = alignByLyricIdx.get(lIdx);
      const vStart = Math.max(0, Math.min(safeDuration - 0.2, al.startTime));
      const vEnd = Math.max(vStart + 0.16, Math.min(safeDuration - 0.04, al.endTime));
      const fullWords = resolveWordTimingsForVerse(al.sourceLyric || verseLines[0].sourceLyric, vStart, vEnd, al.words || null);

      if (verseLines.length === 1) {
        const ln = verseLines[0];
        ln.startTime = vStart;
        ln.vocalEndTime = vEnd;
        ln.wordTimings = fullWords;
        ln.alignStatus = al.status || 'aligned';
        ln.alignConfidence = al.confidence ?? 1;
      } else {
        verseLines.forEach((ln, partIdx) => {
          const range = ln.wordRange;
          let partWords;
          if (Array.isArray(range) && range.length === 2) {
            partWords = fullWords.slice(range[0], range[1]);
          } else {
            const chunk = Math.max(1, Math.ceil(fullWords.length / verseLines.length));
            partWords = fullWords.slice(partIdx * chunk, (partIdx + 1) * chunk);
          }
          if (partWords.length === 0) partWords = fullWords.slice(-1);

          ln.startTime = partWords[0].start;
          ln.vocalEndTime = Math.max(ln.startTime + 0.12, partWords[partWords.length - 1].end);
          ln.wordTimings = partWords;
          ln.alignStatus = al.status || 'aligned';
          ln.alignConfidence = al.confidence ?? 1;
        });
      }
    }
  } else {
    const leadIn = Math.min(1.0, safeDuration * 0.04);
    const outroHold = Math.min(1.2, safeDuration * 0.05);
    const activeSpan = Math.max(2, safeDuration - leadIn - outroHold);

    const lyricLines = timelineLines.filter((l) => l.role === 'lyric');
    const totalWeight = lyricLines.reduce((acc, ln) => acc + Math.max(0.8, Math.min(2.6, 0.65 + (ln.lyricPart || ln.text).trim().length / 26)), 0) || 1;
    let cursorTime = leadIn;

    for (const ln of lyricLines) {
      const weight = Math.max(0.8, Math.min(2.6, 0.65 + (ln.lyricPart || ln.text).trim().length / 26));
      const slot = (weight / totalWeight) * activeSpan;
      let sTime = cursorTime;
      if (useExplicitTimes && typeof ln.time === 'number') {
        sTime = Math.max(0.15, Math.min(safeDuration - 0.8, ln.time));
      }
      cursorTime = Math.max(cursorTime + slot, sTime + slot);
      ln.startTime = sTime;
      ln.vocalEndTime = Math.min(safeDuration - 0.08, sTime + slot * 0.88);
      ln.wordTimings = resolveWordTimingsForVerse(ln.lyricPart || ln.sourceLyric, ln.startTime, ln.vocalEndTime, null);
      ln.alignStatus = useExplicitTimes && typeof ln.time === 'number' ? 'lrc' : 'estimated';
    }
  }

  // Schedule decorative code elements (`code_decor`) cleanly around the anchored lyrics
  for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
    const blockIndices = [];
    timelineLines.forEach((ln, idx) => {
      if (ln.blockIndex === bIdx) blockIndices.push(idx);
    });

    const firstLyricIdx = blockIndices.find((idx) => timelineLines[idx].role === 'lyric' && typeof timelineLines[idx].startTime === 'number');
    const prevBlockEnd = bIdx > 0
      ? Math.max(0, ...timelineLines.filter((l) => l.blockIndex < bIdx && typeof l.vocalEndTime === 'number').map((l) => l.vocalEndTime))
      : 0;

    if (firstLyricIdx !== undefined) {
      const firstLyricStart = timelineLines[firstLyricIdx].startTime;
      const preDecor = blockIndices.filter((idx) => idx < firstLyricIdx && timelineLines[idx].role === 'code_decor');
      if (preDecor.length > 0) {
        const leadWin = Math.min(0.85, Math.max(0.14, (firstLyricStart - prevBlockEnd) * 0.6));
        const earliest = Math.max(prevBlockEnd + 0.04, firstLyricStart - leadWin);
        const slot = Math.max(0.06, (firstLyricStart - 0.03 - earliest) / preDecor.length);
        preDecor.forEach((idx, k) => {
          timelineLines[idx].startTime = Math.max(0, earliest + k * slot);
          timelineLines[idx].vocalEndTime = timelineLines[idx].startTime + Math.max(0.05, slot * 0.88);
          timelineLines[idx].alignStatus = 'structural';
        });
      }
    }

    for (const idx of blockIndices) {
      const ln = timelineLines[idx];
      if (typeof ln.startTime === 'number') continue;
      const prev = idx > 0 ? timelineLines[idx - 1] : null;
      const nextLyric = timelineLines.slice(idx + 1).find((x) => x.role === 'lyric' && typeof x.startTime === 'number');
      const baseT = prev ? (prev.vocalEndTime || prev.startTime + 0.12) + 0.03 : prevBlockEnd + 0.04;
      const maxT = nextLyric ? Math.max(baseT + 0.05, nextLyric.startTime - 0.04) : safeDuration - 0.05;
      ln.startTime = Math.min(baseT, maxT - 0.05);
      ln.vocalEndTime = Math.min(maxT, ln.startTime + 0.16);
      ln.alignStatus = 'structural';
    }
  }

  for (let i = 1; i < timelineLines.length; i++) {
    const prev = timelineLines[i - 1];
    const curr = timelineLines[i];
    if (curr.startTime < prev.startTime + 0.05) {
      if (curr.role === 'lyric' && prev.role === 'code_decor') {
        prev.startTime = Math.max(0, curr.startTime - 0.08);
        prev.vocalEndTime = curr.startTime - 0.02;
      } else {
        curr.startTime = prev.startTime + 0.05;
      }
    }
    if ((prev.vocalEndTime || prev.startTime + 0.1) > curr.startTime - 0.02) {
      prev.vocalEndTime = Math.max(prev.startTime + 0.05, curr.startTime - 0.02);
    }
  }

  for (let i = 0; i < timelineLines.length; i++) {
    const curr = timelineLines[i];
    const next = timelineLines[i + 1];
    const nextCeiling = next ? Math.max(curr.startTime + 0.06, next.startTime - 0.015) : safeDuration - 0.04;
    const vocalWindow = Math.max(0.06, (curr.vocalEndTime || nextCeiling) - curr.startTime);

    let desiredTypeDur;
    if (curr.role === 'lyric') {
      const baseSpan = vocalWindow + Math.min(0.12, Math.max(0, (nextCeiling - (curr.startTime + vocalWindow)) * 0.45));
      const speedScaled =
        Math.abs(typingSpeedMultiplier - 1.0) > 0.015
          ? baseSpan / Math.max(0.45, typingSpeedMultiplier)
          : baseSpan;
      desiredTypeDur = Math.max(0.1, Math.min(nextCeiling - curr.startTime, speedScaled));
    } else {
      desiredTypeDur = Math.max(0.05, Math.min(nextCeiling - curr.startTime, vocalWindow));
    }

    curr.typeDuration = desiredTypeDur;
    curr.endTime = curr.startTime + desiredTypeDur;

    if (curr.role === 'lyric' && (!curr.wordTimings || curr.wordTimings.length === 0)) {
      curr.wordTimings = resolveWordTimingsForVerse(curr.lyricPart || curr.sourceLyric, curr.startTime, curr.endTime, null);
    } else if (curr.role !== 'lyric') {
      curr.wordTimings = [];
    }

    const { leadingSpaces, charTimes, charStartTimes } = buildCharTimingsForLine(
      curr,
      i,
      curr.startTime,
      desiredTypeDur,
      curr.wordTimings,
      typingSpeedMultiplier,
      audioAnalysis
    );
    curr.leadingSpaces = leadingSpaces;
    curr.charTimes = charTimes;
    curr.charStartTimes = charStartTimes;
  }

  return {
    blocks,
    lines: timelineLines,
    duration: safeDuration
  };
}
