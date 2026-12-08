/**
 * Caption looks, as data. Each template maps to the handful of ASS attributes the renderer uses, so
 * a new style is a few numbers here rather than a code change. Sizes are fractions of the clip height
 * so they hold at any output resolution. Colours are ASS &HBBGGRR (note: blue-green-red order).
 */

export type Highlight = "color" | "none";

export interface CaptionTemplate {
  readonly id: string;
  readonly name: string;
  /** Windows-safe font family. */
  readonly font: string;
  readonly sizePct: number; // of height
  readonly outlinePct: number; // of height
  readonly marginVPct: number; // of height, from the bottom
  readonly bold: boolean;
  readonly uppercase: boolean;
  readonly maxWordsPerLine: number;
  /** ASS &HBBGGRR colours. */
  readonly primary: string;
  readonly highlight: string;
  readonly outline: string;
  /** 1 = outline + drop shadow, 3 = filled box behind the text. */
  readonly borderStyle: 1 | 3;
  /** Box fill when borderStyle is 3 (ASS BackColour, &HAABBGGRR with alpha). */
  readonly box: string;
  readonly highlightMode: Highlight;
  /** ASS alignment: 2 = bottom-centre, 5 = middle-centre, 8 = top-centre. */
  readonly alignment: 2 | 5 | 8;
}

const WHITE = "&H00FFFFFF&";
const BLACK = "&H00000000&";
const YELLOW = "&H0000E5FF&"; // warm yellow (the original highlight)
const LIME = "&H0036E8CC&"; // the brand lime, roughly
const MINT = "&H0090EE90&";
const SKY = "&H00F0B34C&";
const PINK = "&H00B469FF&";
const SHADOW_BOX = "&H80000000&";

const base = {
  outlinePct: 0.004,
  marginVPct: 0.28,
  bold: true,
  uppercase: true,
  maxWordsPerLine: 3,
  primary: WHITE,
  outline: BLACK,
  borderStyle: 1 as const,
  box: SHADOW_BOX,
  highlightMode: "color" as const,
  alignment: 2 as const,
};

export const CAPTION_TEMPLATES: readonly CaptionTemplate[] = [
  // The original look; must stay first so it is the default.
  { ...base, id: "classic", name: "Classic", font: "Arial Black", sizePct: 0.058, highlight: YELLOW },
  { ...base, id: "lime", name: "Lime pop", font: "Arial Black", sizePct: 0.058, highlight: LIME },
  { ...base, id: "mint", name: "Mint", font: "Arial Black", sizePct: 0.058, highlight: MINT },
  { ...base, id: "sky", name: "Sky", font: "Arial Black", sizePct: 0.058, highlight: SKY },
  { ...base, id: "pink", name: "Hot pink", font: "Arial Black", sizePct: 0.058, highlight: PINK },
  { ...base, id: "impact", name: "Impact", font: "Impact", sizePct: 0.066, outlinePct: 0.005, highlight: YELLOW },
  { ...base, id: "impact-lime", name: "Impact lime", font: "Impact", sizePct: 0.066, outlinePct: 0.005, highlight: LIME },
  {
    ...base,
    id: "box",
    name: "Dark box",
    font: "Arial Black",
    sizePct: 0.05,
    borderStyle: 3,
    box: "&HCC000000&",
    outline: "&HCC000000&",
    highlight: YELLOW,
  },
  {
    ...base,
    id: "clean",
    name: "Clean",
    font: "Arial",
    sizePct: 0.05,
    uppercase: false,
    maxWordsPerLine: 4,
    highlight: LIME,
  },
  {
    ...base,
    id: "elegant",
    name: "Elegant",
    font: "Georgia",
    sizePct: 0.05,
    bold: false,
    uppercase: false,
    maxWordsPerLine: 4,
    highlight: YELLOW,
  },
  { ...base, id: "center", name: "Centre stage", font: "Arial Black", sizePct: 0.062, marginVPct: 0.45, alignment: 5, highlight: YELLOW },
  { ...base, id: "plain", name: "No highlight", font: "Arial Black", sizePct: 0.056, highlightMode: "none", highlight: WHITE },
];

export const DEFAULT_TEMPLATE = CAPTION_TEMPLATES[0];

export function getCaptionTemplate(id: string | undefined): CaptionTemplate {
  return CAPTION_TEMPLATES.find((t) => t.id === id) ?? DEFAULT_TEMPLATE;
}
