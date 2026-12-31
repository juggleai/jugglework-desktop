import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";

export type Font = "sans" | "serif" | "mono";
export type CanvasSize = { width: number; height: number; scale: number };
export type TextRun = { text: string; x: number; y: number; font: Font; size?: number; color: string };

// Only JSON data goes through stdin. No project strings become program source.
const appKit = `
ObjC.import('AppKit');
const {runs,width,height,scale} = JSON.parse($.NSString.alloc.initWithDataEncoding($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, $.NSUTF8StringEncoding).js);
const fonts = { sans:'PingFangSC-Semibold', serif:'STSongti-SC-Bold', mono:'Menlo-Bold' };
const image = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null,width,height,8,4,true,false,$.NSDeviceRGBColorSpace,0,0);
$.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(image));
$.NSRectFillUsingOperation($.NSMakeRect(0,0,width,height),$.NSCompositingOperationClear);
const paragraph = $.NSMutableParagraphStyle.alloc.init;
paragraph.alignment = $.NSTextAlignmentCenter;
paragraph.lineBreakMode = $.NSLineBreakByCharWrapping;
const attrs = $.NSMutableDictionary.alloc.init;
attrs.setObjectForKey(paragraph,$.NSParagraphStyleAttributeName);
function draw(run) {
  const text = $(run.text);
  const rgb = parseInt(run.color.slice(1),16);
  attrs.setObjectForKey($.NSColor.colorWithSRGBRedGreenBlueAlpha((rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255,1),$.NSForegroundColorAttributeName);
  let size = run.size || 64;
  for (;;) {
    attrs.setObjectForKey($.NSFont.fontWithNameSize(fonts[run.font],size*scale),$.NSFontAttributeName);
    const bounds = text.boundingRectWithSizeOptionsAttributes($.NSMakeSize(width*0.875,4096*scale),1,attrs);
    const h = Math.ceil(bounds.size.height);
    if (run.size || h <= height-140*scale || size <= 32) {
      const w = Math.ceil(bounds.size.width);
      text.drawWithRectOptionsAttributes($.NSMakeRect(run.x*width-w/2,(1-run.y)*height-1-h/2,w,h+2),1,attrs);
      break;
    }
    size -= 4;
  }
}
runs.forEach(draw);
$.NSFileHandle.fileHandleWithStandardOutput.writeData(image.representationUsingTypeProperties($.NSBitmapImageFileTypePNG,$.NSDictionary.dictionary));
`;

const linuxFonts = {
  sans: ["/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"],
  serif: ["/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf"],
  mono: ["/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", "/usr/share/fonts/truetype/liberation2/LiberationMono-Bold.ttf"],
};

export async function titleCard(ffmpeg: string, runs: TextRun[], canvas: CanvasSize, signal: AbortSignal) {
  if (process.platform === "darwin") return rasterize("/usr/bin/osascript", ["-l", "JavaScript", "-e", appKit], signal, JSON.stringify({ runs, ...canvas }));
  const { width, height, scale } = canvas;
  if (process.platform !== "linux") throw new Error("Unsupported platform");
  // drawtext maps a regular file, not a pipe. Keep it private and outside the workspace.
  const tmp = mkdtempSync("/tmp/motion-");
  const files: string[] = [];
  try {
    const filter = runs.map((run, i) => {
      const font = linuxFonts[run.font].find(p => existsSync(p));
      if (!font) throw new Error("Missing system font");
      const file = `${tmp}/title${i}`;
      const size = (run.size ?? 64) * scale;
      const columns = Math.floor(width * (run.size ? 0.875 : 0.8) / size);
      writeFileSync(file, run.text.match(new RegExp(`.{1,${columns}}`, "gu"))!.join("\n"), { flag: "wx", mode: 0o600 });
      files.push(file);
      return `drawtext=fontfile=${font}:textfile=${file}:expansion=none:fontcolor=0x${run.color.slice(1)}:fontsize=${size}` +
        `:x=${Math.round(run.x*width)}-tw/2:y=${Math.round(run.y*height)}-th/2:line_spacing=${12*scale}`;
    }).join(",");
    return await rasterize(ffmpeg, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", `color=c=black@0:s=${width}x${height},format=rgba`, "-vf", filter,
      "-frames:v", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1"], signal);
  } finally {
    for (const file of files) unlinkSync(file);
    rmdirSync(tmp);
  }
}

function rasterize(tool: string, args: string[], signal: AbortSignal, title = "") {
  return new Promise<Buffer>((accept, reject) => {
    const child = execFile(tool, args, { shell: false, env: {}, cwd: "/", signal, killSignal: "SIGKILL",
      timeout: 15000, maxBuffer: 4 * 1024 * 1024, encoding: "buffer" }, (err, data) => {
      if (err || data.toString("ascii", 1, 4) !== "PNG") reject(err ?? new Error("Invalid title card"));
      else accept(data);
    });
    child.stdin?.on("error", reject).end(title);
  });
}
