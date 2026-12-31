import PptxGenJSImport from "pptxgenjs";
import JSZip from "jszip";
import { z } from "zod";

// NodeNext sees the package's CJS declaration wrapper; its runtime default is the constructor.
const PptxGenJS = PptxGenJSImport as unknown as typeof import("pptxgenjs").default;
type Presentation = InstanceType<typeof PptxGenJS>;

const label = z.string().trim().min(1).max(120).regex(/^[\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]+$/u);
export const nativeChartSchema = z.strictObject({
  type: z.enum(["column", "bar", "line", "area", "pie", "doughnut"]),
  categories: z.array(label).min(1).max(60),
  series: z.array(z.strictObject({ name: label, values: z.array(z.number()).min(1).max(60) })).min(1).max(8),
}).superRefine(({ type, categories, series }, ctx) => {
  if (series.some(({ values }) => values.length !== categories.length)) ctx.addIssue({ code: "custom", path: ["series"], message: "Each series needs exactly one value per category" });
  if ((type === "pie" || type === "doughnut") && (series.length !== 1 || series[0]?.values.some(value => value < 0) || !series[0]?.values.some(value => value > 0))) {
    ctx.addIssue({ code: "custom", path: ["series"], message: "Pie and doughnut need one nonnegative series with at least one positive value" });
  }
});

type NativeChart = z.infer<typeof nativeChartSchema>;
const templates = {
  executive: { background: "0B1736", title: "FFFFFF", body: "D9E3F5", accent: "50D5B7", font: "Aptos Display" },
  editorial: { background: "F5EFE3", title: "2A2118", body: "55493C", accent: "C85A3A", font: "Georgia" },
  minimal: { background: "FFFFFF", title: "172033", body: "4B5565", accent: "356AE6", font: "Aptos" },
};

function addChart(deck: Presentation, slide: ReturnType<Presentation["addSlide"]>, chart: NativeChart, box: { x: number; y: number; w: number; h: number }, accent: string) {
  const circular = chart.type === "pie" || chart.type === "doughnut";
  const type = chart.type === "column" ? "bar" : chart.type;
  slide.addChart(deck.ChartType[type], chart.series.map(({ name, values }) => ({ name, labels: chart.categories, values })), {
    ...box, barDir: chart.type === "bar" ? "bar" : "col",
    chartColors: [accent, "E78447", "507ABE", "AA64A0", "549B71", "D1A12D", "4A9CAD", "8B725D"],
    showLegend: circular || chart.series.length > 1,
    legendPos: "b", showValue: circular,
    chartArea: { fill: { color: "FFFFFF" } },
  });
}

async function deckBytes(deck: Presentation) {
  return Buffer.from(await deck.write({ outputType: "nodebuffer", compression: true }) as Buffer);
}

export async function renderNativeChartPresentation(spec: { template: keyof typeof templates; slides: { title: string; subtitle?: string; bullets?: string[]; chart?: NativeChart }[] }) {
  const deck = new PptxGenJS();
  const theme = templates[spec.template];
  deck.layout = "LAYOUT_WIDE";
  for (const page of spec.slides) {
    const slide = deck.addSlide();
    slide.background = { color: theme.background };
    const text = { fontFace: theme.font, color: theme.body, margin: 0 };
    slide.addText(page.title, { ...text, x: 0.85, y: 0.42, w: 11.65, h: 0.75, color: theme.title, bold: true, fontSize: 25, fit: "shrink" });
    if (page.subtitle) slide.addText(page.subtitle, { ...text, x: 0.85, y: 1.22, w: 11.65, h: 0.55, fontSize: 15, fit: "shrink" });
    const bullets = page.bullets ?? [];
    if (bullets.length) slide.addText(bullets.map((item, index) => ({ text: item, options: { bullet: true, breakLine: index < bullets.length - 1 } })), { ...text, x: 0.9, y: 1.95, w: page.chart ? 3.4 : 11.5, h: 4.85, fontSize: 16, fit: "shrink", valign: "top" });
    if (page.chart) addChart(deck, slide, page.chart, { x: bullets.length ? 4.55 : 0.85, y: 1.95, w: bullets.length ? 7.9 : 11.6, h: 4.85 }, theme.accent);
  }
  return deckBytes(deck);
}

/** Use the same chart/workbook writer for Word. Only the host drawing and internal relationship differ. */
export async function nativeWordChartParts(chart: NativeChart) {
  const deck = new PptxGenJS();
  addChart(deck, deck.addSlide(), chart, { x: 0, y: 0, w: 6, h: 3.5 }, templates.minimal.accent);
  const zip = await JSZip.loadAsync(await deckBytes(deck));
  // PptxGenJS allocates its chart IDs across decks in the current process.
  const [chartFile] = zip.file(/^ppt\/charts\/chart\d+\.xml$/);
  const relFile = chartFile && zip.file(chartFile.name.replace(/\/([^/]+)$/, "/_rels/$1.rels"));
  if (!chartFile || !relFile) throw new Error("Native chart parts are unavailable");
  const chartXml = await chartFile.async("string");
  const relXml = await relFile.async("string");
  const link = /<Relationship\b[^>]*\bId="([\w.-]+)"[^>]*\bType="[^"<>]+\/package"[^>]*\bTarget="(?:\.\.\/|\/ppt\/)(embeddings\/[\w.-]+\.xlsx)"[^>]*\/>/.exec(relXml);
  if (!link || /TargetMode=/.test(relXml) || !chartXml.includes(`<c:externalData r:id="${link[1]}"`)) throw new Error("Native chart has no embedded workbook relationship");
  const workbook = zip.file(`ppt/${link[2]}`);
  if (!workbook) throw new Error("Native chart workbook is missing");
  return { chartXml, workbook: await workbook.async("nodebuffer"), workbookRelationshipId: link[1]! };
}
