import { crc32 } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDirectory = join(root, "src/server/documents/parsers/__fixtures__");

mkdirSync(fixtureDirectory, { recursive: true });

function write(name, bytes) {
  writeFileSync(join(fixtureDirectory, name), bytes);
}

function escapePdfText(value) {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function createPdf(pageLines) {
  const objects = [];
  const pageObjectNumbers = [];
  const contentObjectNumbers = [];
  const firstPageObject = 4;

  for (let index = 0; index < pageLines.length; index += 1) {
    contentObjectNumbers.push(firstPageObject + index * 2);
    pageObjectNumbers.push(firstPageObject + index * 2 + 1);
  }

  const catalog = "<< /Type /Catalog /Pages 2 0 R >>";
  const pages = `<< /Type /Pages /Kids [${pageObjectNumbers
    .map((number) => `${number} 0 R`)
    .join(" ")}] /Count ${pageLines.length} >>`;
  const font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

  objects[1] = catalog;
  objects[2] = pages;
  objects[3] = font;

  for (let index = 0; index < pageLines.length; index += 1) {
    const lines = pageLines[index];
    const commands = ["BT", "/F1 11 Tf", "50 750 Td", "14 TL"];

    for (const line of lines) {
      commands.push(`(${escapePdfText(line)}) Tj`, "T*");
    }

    commands.push("ET");
    const stream = commands.join("\n");
    const contentNumber = contentObjectNumbers[index];
    const pageNumber = pageObjectNumbers[index];

    objects[contentNumber] =
      `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
    objects[pageNumber] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentNumber} 0 R >>`;
  }

  let output = "%PDF-1.4\n";
  const offsets = [0];

  for (let index = 1; index < objects.length; index += 1) {
    offsets[index] = Buffer.byteLength(output, "latin1");
    output += `${index} 0 obj\n${objects[index]}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(output, "latin1");
  const size = objects.length;
  output += `xref\n0 ${size}\n0000000000 65535 f \n`;

  for (let index = 1; index < size; index += 1) {
    output += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }

  output += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(output, "latin1");
}

function createStoredZip(files) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;

  for (const [name, content] of files) {
    const nameBytes = Buffer.from(name, "utf8");
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const checksum = crc32(data) >>> 0;
    const local = Buffer.alloc(30);

    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, nameBytes, data);

    const central = Buffer.alloc(46);

    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(localOffset, 42);

    centralParts.push(central, nameBytes);
    localOffset += local.length + nameBytes.length + data.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const localDirectory = Buffer.concat(localParts);
  const eocd = Buffer.alloc(22);

  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(localDirectory.length, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([localDirectory, centralDirectory, eocd]);
}

function createDocx() {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const relationships = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
  const documentRelationships = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`;
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Hello from Dawai DOCX.</w:t></w:r></w:p>
    <w:p><w:r><w:t>Second paragraph with café and naïve.</w:t></w:r></w:p>
    <w:sectPr/>
  </w:body>
</w:document>`;

  return createStoredZip([
    ["[Content_Types].xml", contentTypes],
    ["_rels/.rels", relationships],
    ["word/_rels/document.xml.rels", documentRelationships],
    ["word/document.xml", document],
  ]);
}

const onePagePdf = createPdf([
  ["Hello from Dawai PDF.", "This source is used by the local parser proof of concept."],
]);

const multiPagePdf = createPdf(
  Array.from({ length: 30 }, (_, pageIndex) =>
    Array.from(
      { length: 22 },
      (__, lineIndex) =>
        `Page ${pageIndex + 1}, line ${lineIndex + 1}: Dawai extracts text without truncation.`,
    ),
  ),
);

const sampleHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Dawai parser fixture</title>
    <style>body { color: red; }</style>
    <script>window.secret = "do not extract";</script>
  </head>
  <body>
    <header><h1>Dawai parser fixture</h1></header>
    <main>
      <p>Hello from Dawai HTML.</p>
      <p>Second paragraph with <strong>inline emphasis</strong>.</p>
      <table><tr><th>Term</th><th>Meaning</th></tr><tr><td>Dawai</td><td>Medicine</td></tr></table>
    </main>
    <noscript>This should not be extracted.</noscript>
  </body>
</html>`;

const windows1252Html = Buffer.concat([
  Buffer.from(`<!doctype html><html><head><meta charset="windows-1252"></head><body><p>`, "latin1"),
  Buffer.from([0x93, 0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x94, 0x20, 0x96, 0x20, 0x63, 0x61, 0x66]),
  Buffer.from([0xe9]),
  Buffer.from(`</p></body></html>`, "latin1"),
]);

write("minimal.pdf", onePagePdf);
write("multi-page.pdf", multiPagePdf);
write("minimal.docx", createDocx());
write("sample.txt", Buffer.from("Dawai helps you study.\n\nCafé — naïve.\n", "utf8"));
write("sample.html", Buffer.from(sampleHtml, "utf8"));
write("windows-1252.html", windows1252Html);
write("invalid-utf8.txt", Buffer.from([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0xff, 0x0a]));
