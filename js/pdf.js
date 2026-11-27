// Reads the text out of a PDF statement, on the phone. Uses Mozilla's pdf.js
// (the PDF reader built into Firefox), stored inside this app in vendor/pdfjs,
// so nothing is downloaded and nothing leaves the phone. It's only loaded
// when you actually pick a PDF.

let lib = null;

export async function pdfToLines(bytes) {
  if (!lib) {
    lib = await import("../vendor/pdfjs/pdf.min.mjs");
    lib.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  }
  let doc;
  try {
    doc = await lib.getDocument({
      data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true,
      useSystemFonts: false, disableAutoFetch: true, disableStream: true,
    }).promise;
  } catch (e) {
    if (e?.name === "PasswordException") throw new Error("This PDF is password-protected. Download it again without a password, if your bank allows.");
    throw new Error("I couldn't open that PDF.");
  }
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const { items } = await page.getTextContent();
    // Group text pieces into lines by their height on the page.
    const rows = [];
    for (const it of items) {
      if (!it.str || !it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      let row = rows.find((r) => Math.abs(r.y - y) <= 2.5);
      if (!row) rows.push((row = { y, parts: [] }));
      row.parts.push({ x, w: it.width || 0, s: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      r.parts.sort((a, b) => a.x - b.x);
      let line = "";
      let end = null;
      for (const part of r.parts) {
        if (end !== null && part.x - end > 1) line += "  ";
        else if (line && !/\s$/.test(line) && !/^\s/.test(part.s)) line += end !== null && part.x - end > 0.3 ? " " : "";
        line += part.s;
        end = part.x + part.w;
      }
      lines.push(line.replace(/\s+$/, ""));
    }
    page.cleanup();
  }
  await doc.destroy();
  return lines;
}
