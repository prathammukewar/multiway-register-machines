/** Turning a run into files and pictures. */

const FONTS: [string, string, string][] = [
  ["IBM Plex Sans", "static/fonts/sans.woff2", "400 600"],
  ["IBM Plex Mono", "static/fonts/mono.woff2", "400"],
];

/** An SVG drawn as an image cannot see the page's fonts, so carry them along. */
async function withFonts(text: string, root: string): Promise<string> {
  const faces = await Promise.all(
    FONTS.map(async ([family, path, weight]) => {
      const bytes = new Uint8Array(await (await fetch(new URL(path, root))).arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      const source = `url(data:font/woff2;base64,${btoa(binary)}) format("woff2")`;
      return `@font-face{font-family:"${family}";font-weight:${weight};src:${source}}`;
    }),
  ).catch(() => []);
  return text.replace(/(<svg[^>]*>)/, `$1<style>${faces.join("")}</style>`);
}

export async function toPng(text: string, root: string, scale = 2): Promise<Blob> {
  const size = /width="(\d+)" height="(\d+)"/.exec(text);
  const [width, height] = [Number(size?.[1] ?? 1200), Number(size?.[2] ?? 630)];
  // Browsers refuse very large canvases, so tall graphs come out at a lower scale.
  const fitting = Math.min(scale, 12000 / Math.max(width, height));
  const image = new Image();
  const url = URL.createObjectURL(
    new Blob([await withFonts(text, root)], { type: "image/svg+xml" }),
  );
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("the browser could not draw the picture"));
      image.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * fitting);
    canvas.height = Math.round(height * fitting);
    canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no picture"))), "image/png"),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function save(content: Blob | string, filename: string, type = "text/plain"): void {
  const url = URL.createObjectURL(
    typeof content === "string" ? new Blob([content], { type }) : content,
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
