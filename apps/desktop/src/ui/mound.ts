// The ASCII mound: columns of characters that swell with a loudness. Dictation draws it over the
// composer and the voice overlay draws it in place of a ball. Both share this drawing, the energy
// reading and the colors.

/// Characters from dense to light: the mound's body, its slopes and its spray.
const DENSE = "#$%&8BMW*@", MID = "opqkhdb0XZUYcvunxrjftLCQ2469", LIGHT = "/\\|()?+~-;:,.'`";

/// Width of one character cell, and the most the mound is ever wide.
export const CELL_W = 5.6;
export const MOUND_COLS_MAX = 54;

/// Where the mound stands in its canvas: the columns, the middle and the baseline.
export interface MoundFloor { cols: number; centerX: number; baseY: number }

let levels = new Uint8Array(0);

/// The loudness of an analyser's low frequencies, 0 to 1. Without one, a quiet level.
export function micEnergy(analyser: AnalyserNode | null) {
  if (!analyser) return 0.15;
  if (levels.length !== analyser.frequencyBinCount) levels = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(levels);
  const bins = Math.min(48, levels.length);
  let sum = 0;
  for (let i = 1; i < bins; i++) sum += levels[i] ?? 0;
  return Math.min(1, Math.max(0.14, (sum / (bins * 255)) * 2.9));
}

/// A stable pseudo-random value per cell and tick, for the characters' shimmer.
function hash(x: number, y: number, tick: number) {
  let h = (x * 374761393 + y * 668265263 + tick * 1442695041) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/// Draws the mound at `level` (0 to 1) on its floor. `rgba` colors a character at an alpha.
export function drawMound(ctx: CanvasRenderingContext2D, now: number, level: number, floor: MoundFloor, mono: string, rgba: (a: number) => string) {
  const cellW = CELL_W, cellH = 8, maxRows = 8;
  const { cols, centerX, baseY } = floor;
  const startX = centerX - cols * cellW * 0.5, tick = Math.floor(now / (level > 0.35 ? 48 : 85)), half = (cols - 1) * 0.5;
  ctx.font = `500 9.5px ${mono}`;
  ctx.textBaseline = "alphabetic";

  for (let c = 0; c < cols; c++) {
    const nx = (c - half) / half;
    const bell = Math.exp(-nx * nx * 2.9) * (1 - nx * nx * 0.32);
    const wave = Math.sin(nx * 5.2 + now * 0.007) * 0.12 * level + Math.cos(nx * 9.5 - now * 0.011) * 0.08 * level;
    const height = (1.55 + level * 6.1) * Math.max(0, bell + wave);

    for (let row = 0; row < Math.min(maxRows, Math.ceil(height)); row++) {
      const density = (1 - row / Math.max(1, height)) * bell;
      if (density < 0.05) continue;
      const [chars, alpha] = density > 0.52 ? [DENSE, Math.min(0.92, 0.52 + density * 0.45)] : density > 0.24 ? [MID, 0.26 + density * 0.52] : [LIGHT, 0.11 + density * 0.36];
      ctx.fillStyle = rgba(alpha * Math.min(1, level * 3.2));
      ctx.fillText(chars[Math.floor(hash(c, row, tick) * chars.length) % chars.length], startX + c * cellW, baseY - row * cellH);
    }
  }
}

/// The skin's text and error colors as RGB, and its mono font, read once per play.
export function themeColors(box: HTMLElement) {
  const cs = getComputedStyle(box);
  return { fg: rgb(cs.color, [227, 228, 230]), err: rgb(cs.getPropertyValue("--err"), [235, 87, 87]), mono: cs.getPropertyValue("--mono").trim() || "ui-monospace, monospace" };
}

function rgb(css: string, fallback: number[]) {
  const probe = document.createElement("span");
  probe.style.color = css.trim();
  probe.style.display = "none";
  document.body.append(probe);
  const match = getComputedStyle(probe).color.match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  probe.remove();
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : fallback;
}
