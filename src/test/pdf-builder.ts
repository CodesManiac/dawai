function escapePdfText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

export function buildPdf(pageLines: readonly (readonly string[])[]): Uint8Array {
  const objects: string[] = [];
  const pageObjectNumbers: number[] = [];
  const contentObjectNumbers: number[] = [];
  const firstPageObject = 4;

  for (let index = 0; index < pageLines.length; index += 1) {
    contentObjectNumbers.push(firstPageObject + index * 2);
    pageObjectNumbers.push(firstPageObject + index * 2 + 1);
  }

  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageObjectNumbers
    .map((number) => `${number} 0 R`)
    .join(" ")}] /Count ${pageLines.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

  for (let index = 0; index < pageLines.length; index += 1) {
    const commands = ["BT", "/F1 11 Tf", "50 750 Td", "14 TL"];

    for (const line of pageLines[index] ?? []) {
      commands.push(`(${escapePdfText(line)}) Tj`, "T*");
    }

    commands.push("ET");
    const stream = commands.join("\n");
    objects[contentObjectNumbers[index]!] =
      `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
    objects[pageObjectNumbers[index]!] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjectNumbers[index]} 0 R >>`;
  }

  let output = "%PDF-1.4\n";
  const offsets: number[] = [0];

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

  return new Uint8Array(Buffer.from(output, "latin1"));
}
