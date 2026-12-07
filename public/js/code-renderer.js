/**
 * High-DPI Canvas Texture Renderer for Progressive Typewriter Source Code
 * Renders syntax-highlighted monospaced code with blinking luminous cursor,
 * active line highlight, smooth scrolling, and block transitions.
 */

export const COLOR_PRESETS = {
  neonMatrix: {
    name: 'Neon Matrix',
    primary: '#00ff88',     // Neon green (functions/accents)
    secondary: '#a3ff12',   // Lime green (strings/literals)
    tertiary: '#6ee7ff',    // Light blue (keywords/types)
    text: '#eefcf5',        // Crisp phosphor white (variables/punctuation)
    comment: '#3b7359',     // Muted emerald comment
    grid: '#00e676',        // 3D floor grid
    cursor: '#b8ffcf'       // Luminous cursor core
  },
  cyberCyan: {
    name: 'Cyber Lime & Cyan',
    primary: '#5ef2ff',
    secondary: '#9dff3b',
    tertiary: '#00ff9d',
    text: '#f2fdff',
    comment: '#3a6c7a',
    grid: '#2ce6ff',
    cursor: '#d6fcff'
  },
  emeraldMinimal: {
    name: 'Phosphor Terminal',
    primary: '#39ff7a',
    secondary: '#c5ff59',
    tertiary: '#80f5ff',
    text: '#f4fff8',
    comment: '#356647',
    grid: '#1de968',
    cursor: '#ffffff'
  }
};

export const CODE_FONT_SIZE = 29;
export const CODE_LINE_HEIGHT = 52;
export const CODE_TOP_ANCHOR_Y = 740;

export function computeContinuousLinePosition(lines, t) {
  if (!lines || lines.length === 0) return 0;
  let pos = 0;
  for (let j = 1; j < lines.length; j++) {
    const ln = lines[j];
    const prev = lines[j - 1];
    const prevEnd = prev.endTime ?? (prev.startTime + 0.25);
    const gap = Math.max(0, ln.startTime - prevEnd);
    // Anticipate vertical scroll slightly inside natural gaps so line changes feel animated rather than sudden
    const lead = gap >= 0.08 ? Math.min(0.15, gap * 0.55) : 0;
    const transStart = Math.max(prev.startTime + 0.03, ln.startTime - lead);
    const tail = Math.min(0.26, Math.max(0.18, (ln.typeDuration || 0.42) * 0.5));
    const transEnd = Math.max(transStart + 0.22, ln.startTime + tail);
    if (t <= transStart) break;
    const p = Math.min(1, (t - transStart) / (transEnd - transStart));
    pos += p * p * (3 - 2 * p);
  }
  return pos;
}

export function computeScrollAndActiveY(lines, t, topAnchorY = CODE_TOP_ANCHOR_Y, lineHeight = CODE_LINE_HEIGHT) {
  const fractionalLine = computeContinuousLinePosition(lines, t);
  const scrollLine = fractionalLine;
  const activeCanvasY = topAnchorY + (fractionalLine - scrollLine) * lineHeight;
  return { fractionalLine, scrollLine, activeCanvasY };
}

export class CodeCanvasRenderer {
  constructor(width = 1280, height = 1920, options = {}) {
    this.width = width;
    this.height = height;
    this.scale = Math.max(1, Number(options.scale) || 1);
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.round(width * this.scale);
    this.canvas.height = Math.round(height * this.scale);
    this.ctx = this.canvas.getContext('2d');

    // Echo / Ghost background layer canvas (shows deeper memory context)
    this.echoCanvas = document.createElement('canvas');
    this.echoCanvas.width = 1024;
    this.echoCanvas.height = 1536;
    this.echoCtx = this.echoCanvas.getContext('2d');

    this.fontSize = CODE_FONT_SIZE;
    this.lineHeight = CODE_LINE_HEIGHT;
    this.paddingX = 88;
    this.topAnchorY = CODE_TOP_ANCHOR_Y;
    this.maxVisibleLines = 24;
    this.smoothScrollLine = 0;
  }

  getTokenColor(type, palette) {
    switch (type) {
      case 'keyword':
        return palette.tertiary; // light blue
      case 'type':
        return palette.tertiary;
      case 'function':
        return palette.primary; // neon green
      case 'lyric_string':
      case 'value_ident':
        return palette.secondary; // lime green (expressive lyric value)
      case 'string':
        return palette.secondary;
      case 'boolean':
      case 'number':
        return palette.secondary;
      case 'operator':
        return palette.primary;
      case 'comment':
        return palette.comment;
      case 'variable':
      case 'punctuation':
      default:
        return palette.text; // white/phosphor
    }
  }

  /**
   * Compute exact state of typing at time t (deterministic, zero mutable drift!)
   */
  evaluateTimelineAt(timeline, t) {
    const lines = timeline?.lines || [];
    if (lines.length === 0) {
      return {
        activeIndex: -1,
        visibleCharCount: 0,
        cursorBlink: true,
        isTyping: false,
        completedLines: 0,
        activeBlockIndex: 0,
        isChorus: false,
        blockTransitionPulse: 0
      };
    }

    let activeIndex = -1;
    for (let i = 0; i < lines.length; i++) {
      if (t >= lines[i].startTime) {
        activeIndex = i;
      } else {
        break;
      }
    }

    if (activeIndex === -1) {
      // Pre-roll before first line: show subtle waiting cursor at line 0
      const blink = Math.sin(t * Math.PI * 3.0) > 0;
      return {
        activeIndex: 0,
        visibleCharCount: 0,
        cursorBlink: blink,
        isTyping: false,
        preRoll: true,
        activeBlockIndex: 0,
        isChorus: false,
        blockTransitionPulse: 0
      };
    }

    const activeLine = lines[activeIndex];
    const charTimes = activeLine.charTimes || [];
    const charStartTimes = activeLine.charStartTimes || [];
    const leadingSpaces = activeLine.leadingSpaces || 0;
    let revealed = leadingSpaces;
    for (let c = 0; c < charTimes.length; c++) {
      if (t >= charTimes[c]) {
        revealed++;
      } else {
        break;
      }
    }

    let subCharProgress = 0;
    const pendingIdx = revealed - leadingSpaces;
    if (pendingIdx >= 0 && pendingIdx < charTimes.length) {
      const cStartT =
        typeof charStartTimes[pendingIdx] === 'number'
          ? charStartTimes[pendingIdx]
          : pendingIdx > 0
            ? charTimes[pendingIdx - 1]
            : activeLine.startTime;
      const cEndT = charTimes[pendingIdx];
      if (t > cStartT && cEndT > cStartT) {
        subCharProgress = Math.max(0, Math.min(1, (t - cStartT) / (cEndT - cStartT)));
      }
    }

    const isTyping = t < activeLine.endTime + 0.08 || subCharProgress > 0;
    // Cursor stays solid while typing, blinks smoothly during natural pauses
    const pauseTime = Math.max(0, t - activeLine.endTime);
    const cursorBlink = isTyping ? true : Math.sin(pauseTime * Math.PI * 2.6) > -0.25;

    // Detect recent block change for smooth transition pulse
    let blockTransitionPulse = 0;
    if (activeLine.lineInBlock === 0 || activeLine.kind === 'function_open') {
      const dt = t - activeLine.startTime;
      if (dt >= 0 && dt < 0.7) {
        blockTransitionPulse = 1.0 - dt / 0.7;
      }
    }

    return {
      activeIndex,
      visibleCharCount: Math.min(activeLine.text.length, revealed),
      subCharProgress,
      cursorBlink,
      isTyping,
      preRoll: false,
      activeBlockIndex: activeLine.blockIndex || 0,
      isChorus: Boolean(activeLine.isChorus),
      blockTransitionPulse
    };
  }

  render(timeline, t, palette, audioSample = { rms: 0.2, pulse: 0 }) {
    const ctx = this.ctx;
    const W = this.width;
    const H = this.height;
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const lines = timeline?.lines || [];
    const state = this.evaluateTimelineAt(timeline, t);
    const activeIdx = state.activeIndex;

    // Continuous C1-smooth scroll from the very first line change downward (zero sudden snap)
    const { fractionalLine, scrollLine, activeCanvasY } = computeScrollAndActiveY(
      lines,
      t,
      this.topAnchorY,
      this.lineHeight
    );

    const activeLineStart = activeIdx >= 0 ? (lines[activeIdx]?.startTime || 0) : 0;
    const lineTransitionRaw = activeIdx > 0 ? Math.min(1, Math.max(0, (t - activeLineStart) / 0.24)) : 1;
    const lineTransitionEase = lineTransitionRaw * lineTransitionRaw * (3 - 2 * lineTransitionRaw);

    // Subtle terminal header bar (minimalist, no window chrome, just telemetry glyphs)
    ctx.save();
    ctx.font = `500 20px "JetBrains Mono", "SF Mono", "Fira Code", Menlo, monospace`;
    ctx.fillStyle = palette.comment;
    ctx.globalAlpha = 0.75;
    const secName = (activeIdx >= 0 && lines[activeIdx]?.blockId) ? lines[activeIdx].blockId.toUpperCase() : 'INIT';
    const timeStr = `${t.toFixed(2)}s`;
    ctx.fillText(`// SYS.LYRIC_STREAM :: ${secName}`, this.paddingX, 170);
    const rightLabel = `T+${timeStr}`;
    const rW = ctx.measureText(rightLabel).width;
    ctx.fillText(rightLabel, W - this.paddingX - rW, 170);

    // Thin hairline divider
    ctx.strokeStyle = palette.primary;
    ctx.globalAlpha = 0.22 + (audioSample.pulse || 0) * 0.25;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(this.paddingX, 195);
    ctx.lineTo(W - this.paddingX, 195);
    ctx.stroke();
    ctx.restore();

    if (lines.length === 0) {
      return { cursorNormX: 0, cursorNormY: 0, activeLineNormY: 0, ...state };
    }

    const fontSpec = `500 ${this.fontSize}px "JetBrains Mono", "SF Mono", "Fira Code", Menlo, "Hiragino Sans", "PingFang SC", "Noto Sans CJK JP", monospace`;
    ctx.font = fontSpec;
    ctx.textBaseline = 'middle';

    // Clip code area cleanly with soft top/bottom fade
    const areaTop = 230;
    const areaBottom = H - 180;

    let cursorScreenX = this.paddingX + 64;
    let cursorScreenY = activeCanvasY;
    let prevCompletedEndX = null;
    let prevCompletedY = null;

    // Animated sliding highlight band anchored smoothly on the active transition track
    if (activeIdx >= 0 && !state.preRoll) {
      ctx.save();
      const glowPulse = 0.085 + (audioSample.pulse || 0) * 0.095 + state.blockTransitionPulse * 0.08;
      const grad = ctx.createLinearGradient(this.paddingX - 24, activeCanvasY, W - this.paddingX, activeCanvasY);
      grad.addColorStop(0, this.hexToRgba(palette.primary, glowPulse * 2.0));
      grad.addColorStop(0.55, this.hexToRgba(palette.primary, glowPulse));
      grad.addColorStop(1, this.hexToRgba(palette.primary, 0.0));
      ctx.fillStyle = grad;
      ctx.fillRect(
        this.paddingX - 24,
        activeCanvasY - this.lineHeight * 0.48,
        W - this.paddingX * 2 + 24,
        this.lineHeight * 0.96
      );

      // Crisp glowing left indicator bar glides cleanly across line transitions
      ctx.shadowColor = palette.primary;
      ctx.shadowBlur = 15 + (1 - lineTransitionEase) * 8;
      ctx.fillStyle = palette.primary;
      ctx.fillRect(
        this.paddingX - 24,
        activeCanvasY - this.lineHeight * 0.42,
        4,
        this.lineHeight * 0.84
      );
      ctx.restore();
    }

    // Draw visible lines
    const firstIdx = Math.max(0, Math.floor(scrollLine) - 12);
    const lastIdx = Math.min(activeIdx, lines.length - 1);

    for (let i = firstIdx; i <= lastIdx; i++) {
      const line = lines[i];
      const baseY = this.topAnchorY + (i - scrollLine) * this.lineHeight;
      const enterLiftY = i === activeIdx && activeIdx > 0 ? (1 - lineTransitionEase) * 5.0 : 0;
      const y = baseY + enterLiftY;
      if (y < areaTop - this.lineHeight || y > areaBottom + this.lineHeight) continue;

      const isActive = i === activeIdx;
      const isJustCompleted = i === activeIdx - 1;
      const distFromActive = Math.abs(i - activeIdx);

      // Vertical edge fade + smooth crossfade when transitioning from line i-1 -> i
      let alpha = 1.0;
      if (y < areaTop + 140) {
        alpha *= Math.max(0, (y - areaTop) / 140);
      }
      if (y > areaBottom - 120) {
        alpha *= Math.max(0, (areaBottom - y) / 120);
      }
      if (!isActive) {
        const recededAlpha = Math.max(0.32, 0.88 - distFromActive * 0.045);
        alpha *= isJustCompleted ? (1.0 - lineTransitionEase) * 1.0 + lineTransitionEase * recededAlpha : recededAlpha;
      } else if (activeIdx > 0) {
        alpha *= 0.86 + 0.14 * lineTransitionEase;
      }
      // Keep decorative code framing subtler than actual sung lyrics
      if (line.role === 'code_decor' && !isActive) {
        const decorDim = isJustCompleted ? (1.0 - lineTransitionEase) * 0.92 + lineTransitionEase * 0.72 : 0.72;
        alpha *= decorDim;
      }

      if (alpha <= 0.01) continue;

      // Line number gutter
      ctx.save();
      const numAlpha = isActive ? 0.85 : isJustCompleted ? 0.85 - 0.50 * lineTransitionEase : 0.35;
      ctx.globalAlpha = alpha * numAlpha;
      ctx.font = `400 22px "JetBrains Mono", "SF Mono", "Fira Code", Menlo, monospace`;
      ctx.fillStyle = isActive ? palette.primary : palette.comment;
      const numStr = String(i + 1).padStart(2, '0');
      ctx.fillText(numStr, this.paddingX - 4, y);
      ctx.restore();

      // Syntax-highlighted tokens up to visibleCharCount (if active) or full line (if completed)
      const charsToDraw = isActive ? state.visibleCharCount : line.text.length;
      const startX = this.paddingX + 52;
      const maxLineW = W - this.paddingX - startX;

      ctx.save();
      ctx.font = fontSpec;
      ctx.globalAlpha = alpha;

      // Measure full line width to apply clean uniform fit scaling if a lyric is very long
      const fullWidth = ctx.measureText(line.text).width;
      const lineScaleX = fullWidth > maxLineW ? Math.max(0.68, maxLineW / fullWidth) : 1.0;

      if (isJustCompleted) {
        prevCompletedEndX = startX + fullWidth * lineScaleX;
        prevCompletedY = y;
      }

      let cursorX = startX;
      let drawnChars = 0;
      const incomingSub = isActive ? (state.subCharProgress || 0) : 0;
      const leadingSpaces = line.leadingSpaces || 0;
      const charStarts = line.charStartTimes || [];
      const charEnds = line.charTimes || [];

      for (let tIdx = 0; tIdx < line.tokens.length; tIdx++) {
        const tok = line.tokens[tIdx];
        if (drawnChars >= charsToDraw) {
          if (incomingSub > 0 && tok.text.length > 0 && drawnChars === charsToDraw) {
            const incomingCh = tok.text[0];
            const color = this.getTokenColor(tok.type, palette);
            cursorX = this.drawIncomingGlyph(
              ctx,
              incomingCh,
              cursorX,
              y,
              lineScaleX,
              alpha,
              color,
              incomingSub,
              audioSample
            );
          }
          break;
        }

        const tokenStartIdx = drawnChars;
        const remaining = charsToDraw - drawnChars;
        const slice = tok.text.slice(0, remaining);
        drawnChars += slice.length;

        if (!slice) continue;

        const color = this.getTokenColor(tok.type, palette);
        const baseBlur = isActive && tok.type === 'lyric_string'
          ? 12 + (audioSample.pulse || 0) * 8
          : isActive || tok.type === 'function' || tok.type === 'keyword' || tok.type === 'lyric_string' || tok.type === 'string'
            ? (isActive ? 9 + (audioSample.pulse || 0) * 5 : 4)
            : 0;

        cursorX = this.drawTokenSliceWithGlyphSettle(
          ctx,
          slice,
          tokenStartIdx,
          leadingSpaces,
          charStarts,
          charEnds,
          t,
          cursorX,
          y,
          lineScaleX,
          alpha,
          color,
          baseBlur
        );

        if (drawnChars === charsToDraw && slice.length < tok.text.length) {
          if (incomingSub > 0) {
            const incomingCh = tok.text[slice.length];
            cursorX = this.drawIncomingGlyph(
              ctx,
              incomingCh,
              cursorX,
              y,
              lineScaleX,
              alpha,
              color,
              incomingSub,
              audioSample
            );
          }
          break;
        }
      }
      ctx.restore();

      if (isActive) {
        cursorScreenX = cursorX;
        cursorScreenY = y;
      }
    }

    // Animated carriage-return handoff arc when jumping from previous line -> new active line
    const handoffDt = activeIdx > 0 ? t - activeLineStart : 1.0;
    if (handoffDt >= 0 && handoffDt < 0.17 && prevCompletedEndX !== null && prevCompletedY !== null) {
      const hp = Math.min(1, handoffDt / 0.17);
      const easeOut = 1 - (1 - hp) * (1 - hp);
      const trailX = prevCompletedEndX + (cursorScreenX + 3 - prevCompletedEndX) * easeOut;
      const trailY = prevCompletedY + (cursorScreenY - prevCompletedY) * easeOut;
      const trailAlpha = (1 - hp) * (1 - hp);

      ctx.save();
      const grad = ctx.createLinearGradient(prevCompletedEndX, prevCompletedY, trailX, trailY);
      grad.addColorStop(0, this.hexToRgba(palette.primary, 0.0));
      grad.addColorStop(1, this.hexToRgba(palette.primary, 0.42 * trailAlpha));
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(prevCompletedEndX, prevCompletedY);
      ctx.quadraticCurveTo(trailX + 18, (prevCompletedY + trailY) * 0.5, trailX, trailY);
      ctx.stroke();

      ctx.globalAlpha = 0.72 * trailAlpha;
      ctx.shadowColor = palette.primary;
      ctx.shadowBlur = 14;
      ctx.fillStyle = palette.cursor || '#ffffff';
      const cursorH = this.fontSize * 1.1;
      ctx.fillRect(trailX, trailY - cursorH / 2, 8, cursorH);
      ctx.restore();
    }

    // Draw crisp luminous typing cursor (tight glow so adjacent characters stay legible)
    if (state.cursorBlink) {
      ctx.save();
      const entryBoost = handoffDt >= 0 && handoffDt < 0.17 ? (1 - handoffDt / 0.17) * 10 : 0;
      const pulseBoost = (audioSample.pulse || 0) * 8 + entryBoost;
      ctx.shadowColor = palette.primary;
      ctx.shadowBlur = 14 + pulseBoost;
      ctx.fillStyle = palette.cursor || '#ffffff';
      if (handoffDt >= 0 && handoffDt < 0.12) {
        ctx.globalAlpha = Math.min(1, 0.35 + (handoffDt / 0.12) * 0.65);
      }
      const cursorW = state.isTyping ? 11 : 10;
      const cursorH = this.fontSize * 1.1;
      ctx.fillRect(cursorScreenX + 3, cursorScreenY - cursorH / 2, cursorW, cursorH);

      const haloGrad = ctx.createRadialGradient(
        cursorScreenX + 8,
        cursorScreenY,
        1,
        cursorScreenX + 8,
        cursorScreenY,
        24 + pulseBoost
      );
      haloGrad.addColorStop(0, this.hexToRgba(palette.primary, 0.28 + entryBoost * 0.018));
      haloGrad.addColorStop(1, this.hexToRgba(palette.primary, 0));
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(cursorScreenX + 8, cursorScreenY, 24 + pulseBoost, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Also update echoCanvas (subtle dimmed copy for deeper 3D parallax memory layer)
    this.renderEchoLayer(palette);

    return {
      cursorNormX: (cursorScreenX / W) * 2 - 1, // -1..1
      cursorNormY: 1 - (cursorScreenY / H) * 2, // -1..1
      activeLineNormY: 1 - (cursorScreenY / H) * 2,
      ...state
    };
  }

  renderEchoLayer(palette) {
    const eCtx = this.echoCtx;
    const eW = this.echoCanvas.width;
    const eH = this.echoCanvas.height;
    eCtx.clearRect(0, 0, eW, eH);
    eCtx.save();
    eCtx.filter = 'blur(5px)';
    eCtx.globalAlpha = 0.14;
    eCtx.drawImage(this.canvas, 0, 0, eW, eH);
    eCtx.restore();

    // Subtle scan tint
    eCtx.save();
    eCtx.globalCompositeOperation = 'source-atop';
    eCtx.fillStyle = this.hexToRgba(palette.tertiary, 0.28);
    eCtx.fillRect(0, 0, eW, eH);
    eCtx.restore();
  }

  hexToRgba(hex, alpha) {
    const clean = hex.replace('#', '');
    const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
    const num = parseInt(full, 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  drawFittedText(ctx, str, x, y, lineScaleX) {
    if (lineScaleX < 1.0) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(lineScaleX, 1);
      ctx.fillText(str, 0, 0);
      ctx.restore();
    } else {
      ctx.fillText(str, x, y);
    }
  }

  /**
   * Draw the next partially arriving glyph and glide cursor smoothly across it.
   */
  drawIncomingGlyph(ctx, ch, cursorX, y, lineScaleX, alpha, color, incomingSub, audioSample) {
    const chW = ctx.measureText(ch).width * lineScaleX;
    if (incomingSub > 0.02) {
      const p = Math.min(1, Math.max(0, (incomingSub - 0.02) / 0.92));
      const ease = p * p * (3 - 2 * p);
      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = alpha * (0.08 + 0.66 * ease);
      ctx.shadowColor = color;
      ctx.shadowBlur = 12 + (1 - ease) * 10 + (audioSample.pulse || 0) * 6;
      const dy = (1 - ease) * 3.0;
      this.drawFittedText(ctx, ch, cursorX, y + dy, lineScaleX);
      ctx.restore();
    }
    const smooth = incomingSub * incomingSub * (3 - 2 * incomingSub);
    const glide = 0.55 * incomingSub + 0.45 * smooth;
    return cursorX + chW * glide;
  }

  /**
   * Batch-render settled characters in a single fillText call, then apply a short
   * soft opacity + glow + micro-settle tail to characters revealed in the last ~75ms.
   */
  drawTokenSliceWithGlyphSettle(
    ctx,
    slice,
    tokenStartIdx,
    leadingSpaces,
    charStarts,
    charEnds,
    t,
    startX,
    y,
    lineScaleX,
    alpha,
    color,
    baseBlur
  ) {
    let settleFrom = slice.length;
    if (charEnds.length > 0) {
      const scanLimit = Math.max(0, slice.length - 8);
      for (let k = slice.length - 1; k >= scanLimit; k--) {
        const relIdx = tokenStartIdx + k - leadingSpaces;
        if (relIdx < 0 || relIdx >= charEnds.length) break;
        const cStart = typeof charStarts[relIdx] === 'number' ? charStarts[relIdx] : charEnds[relIdx] - 0.03;
        const settleEnd = Math.max(cStart + 0.075, charEnds[relIdx] + 0.070);
        if (t < settleEnd) {
          settleFrom = k;
        } else {
          break;
        }
      }
    }

    let x = startX;
    if (settleFrom > 0) {
      const settled = slice.slice(0, settleFrom);
      ctx.fillStyle = color;
      ctx.globalAlpha = alpha;
      if (baseBlur > 0) {
        ctx.shadowColor = color;
        ctx.shadowBlur = baseBlur;
      } else {
        ctx.shadowBlur = 0;
      }
      this.drawFittedText(ctx, settled, x, y, lineScaleX);
      x += ctx.measureText(settled).width * lineScaleX;
    }

    for (let k = settleFrom; k < slice.length; k++) {
      const ch = slice[k];
      const relIdx = tokenStartIdx + k - leadingSpaces;
      const cStart = typeof charStarts[relIdx] === 'number' ? charStarts[relIdx] : (charEnds[relIdx] || t) - 0.03;
      const cEnd = typeof charEnds[relIdx] === 'number' ? charEnds[relIdx] : t;
      const span = Math.max(0.075, cEnd - cStart + 0.070);
      const p = Math.min(1, Math.max(0, (t - cStart) / span));
      const ease = p * p * (3 - 2 * p);

      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = alpha * (0.36 + 0.64 * ease);
      ctx.shadowColor = color;
      ctx.shadowBlur = baseBlur + (1 - ease) * 14;
      const dy = (1 - ease) * 2.2;
      this.drawFittedText(ctx, ch, x, y + dy, lineScaleX);
      ctx.restore();
      x += ctx.measureText(ch).width * lineScaleX;
    }

    return x;
  }
}
