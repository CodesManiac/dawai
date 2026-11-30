import { SourceExtractionError } from "@/server/documents/parsers/errors";
import {
  MAX_DOCX_XML_ATTRIBUTES,
  MAX_DOCX_XML_ATTRIBUTES_PER_ELEMENT,
  MAX_DOCX_XML_DEPTH,
  MAX_DOCX_XML_ELEMENTS,
} from "@/server/documents/parsers/limits";

/**
 * Bounded XML validation for DOCX parts.
 *
 * Mammoth parses DOCX XML with its own XML reader. Before Mammoth sees the
 * archive, this validator rejects DTDs and entity declarations, unknown entity
 * references, excessive nesting or element counts, and malformed markup. That
 * removes the entity-expansion and deep-nesting attack surface without adding a
 * general-purpose XML parser dependency.
 *
 * The parser is deliberately linear and does not resolve entities. It accepts
 * the five predefined XML entities and numeric character references only.
 */

const PREDEFINED_ENTITIES = new Set(["amp", "lt", "gt", "quot", "apos"]);

function malformed(message: string, cause?: unknown): never {
  throw new SourceExtractionError("malformed_docx", message, cause ? { cause } : undefined);
}

function xmlLimit(message: string): never {
  throw new SourceExtractionError("docx_limit_exceeded", message);
}

function isWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function isValidXmlCodePoint(code: number): boolean {
  return (
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

function assertValidXmlCharacters(xml: string): void {
  for (let index = 0; index < xml.length; index += 1) {
    const code = xml.charCodeAt(index);

    if (code >= 0xd800 && code <= 0xdbff) {
      const low = xml.charCodeAt(index + 1);

      if (low < 0xdc00 || low > 0xdfff) {
        malformed("The DOCX XML contains an invalid character.");
      }

      index += 1;
      continue;
    }

    if ((code >= 0xdc00 && code <= 0xdfff) || !isValidXmlCodePoint(code)) {
      malformed("The DOCX XML contains an invalid character.");
    }
  }
}

function isNameCharacter(code: number): boolean {
  // Names are intentionally permissive across Unicode. The dangerous
  // delimiters are rejected explicitly; a name cannot contain whitespace,
  // markup delimiters, quotes, equals, or slash.
  return !(
    isWhitespace(code) ||
    code === 0x3c || // <
    code === 0x3e || // >
    code === 0x22 || // "
    code === 0x27 || // '
    code === 0x3d || // =
    code === 0x2f || // /
    code === 0x26 || // &
    code === 0x3b || // ;
    code === 0x00
  );
}

function validateEntityReference(xml: string, start: number): number {
  const end = xml.indexOf(";", start + 1);

  if (end === -1 || end - start > 32) {
    malformed("The DOCX XML contains an unterminated entity reference.");
  }

  const body = xml.slice(start + 1, end);

  if (body.startsWith("#")) {
    const numeric = body.slice(1);
    const isHex = numeric.startsWith("x") || numeric.startsWith("X");
    const digits = isHex ? numeric.slice(1) : numeric;

    if (digits.length === 0 || !(isHex ? /^[0-9a-f]+$/i : /^[0-9]+$/).test(digits)) {
      malformed("The DOCX XML contains an invalid character reference.");
    }

    const codePoint = Number.parseInt(digits, isHex ? 16 : 10);

    if (!Number.isSafeInteger(codePoint) || !isValidXmlCodePoint(codePoint)) {
      malformed("The DOCX XML contains an invalid character reference.");
    }

    return end + 1;
  }

  if (!PREDEFINED_ENTITIES.has(body)) {
    malformed("The DOCX XML uses an entity that is not allowed.");
  }

  return end + 1;
}

function validateTextEntities(xml: string, start: number, end: number): void {
  let index = start;

  while (index < end) {
    const ampersand = xml.indexOf("&", index);

    if (ampersand === -1 || ampersand >= end) {
      return;
    }

    const next = validateEntityReference(xml, ampersand);

    if (next > end) {
      malformed("The DOCX XML contains an unterminated entity reference.");
    }

    index = next;
  }
}

function validateXmlDeclaration(xml: string): void {
  if (!xml.startsWith("<?xml")) {
    return;
  }

  const end = xml.indexOf("?>");

  if (end === -1) {
    malformed("The DOCX XML declaration is unterminated.");
  }

  const declaration = xml.slice(0, end + 2);
  const encoding = /encoding\s*=\s*["']([^"']+)["']/i.exec(declaration)?.[1];

  if (encoding && !/^utf-?8$/i.test(encoding)) {
    malformed("The DOCX XML must use UTF-8 encoding.");
  }
}

export function validateDocxXml(bytes: Uint8Array, entryName: string): void {
  let xml: string;

  try {
    xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    malformed(`The ${entryName} part is not valid UTF-8 XML.`, error);
  }

  if (xml.charCodeAt(0) === 0xfeff) {
    xml = xml.slice(1);
  }

  if (xml.length === 0) {
    malformed(`The ${entryName} part is empty.`);
  }

  assertValidXmlCharacters(xml);
  validateXmlDeclaration(xml);

  const stack: string[] = [];
  let index = 0;
  let rootSeen = false;
  let elementCount = 0;
  let attributeCount = 0;

  while (index < xml.length) {
    if (xml[index] !== "<") {
      const next = xml.indexOf("<", index);

      if (next === -1) {
        malformed("The DOCX XML is truncated.");
      }

      if (stack.length === 0) {
        for (let cursor = index; cursor < next; cursor += 1) {
          if (!isWhitespace(xml.charCodeAt(cursor))) {
            malformed("The DOCX XML has text outside the root element.");
          }
        }
      } else {
        const cdataEnd = xml.indexOf("]]>", index);

        if (cdataEnd !== -1 && cdataEnd < next) {
          malformed("The DOCX XML contains an invalid CDATA terminator.");
        }

        validateTextEntities(xml, index, next);
      }

      index = next;
      continue;
    }

    if (xml.startsWith("<!--", index)) {
      const end = xml.indexOf("-->", index + 4);

      if (end === -1) {
        malformed("The DOCX XML contains an unterminated comment.");
      }

      if (xml.slice(index + 4, end).includes("--")) {
        malformed("The DOCX XML contains an invalid comment.");
      }

      index = end + 3;
      continue;
    }

    if (xml.startsWith("<![CDATA[", index)) {
      if (stack.length === 0) {
        malformed("The DOCX XML has CDATA outside the root element.");
      }

      const end = xml.indexOf("]]>", index + 9);

      if (end === -1) {
        malformed("The DOCX XML contains an unterminated CDATA section.");
      }

      index = end + 3;
      continue;
    }

    if (xml.startsWith("<?", index)) {
      const end = xml.indexOf("?>", index + 2);

      if (end === -1) {
        malformed("The DOCX XML contains an unterminated processing instruction.");
      }

      index = end + 2;
      continue;
    }

    if (xml.startsWith("<!", index)) {
      // DOCTYPE, ENTITY, ELEMENT, ATTLIST, and NOTATION declarations are all
      // rejected. DOCX parts do not need a DTD.
      malformed("The DOCX XML must not contain DTD or entity declarations.");
    }

    if (xml.startsWith("</", index)) {
      index += 2;

      while (index < xml.length && isWhitespace(xml.charCodeAt(index))) {
        index += 1;
      }

      const nameStart = index;

      while (index < xml.length && isNameCharacter(xml.charCodeAt(index))) {
        index += 1;
      }

      const name = xml.slice(nameStart, index);

      while (index < xml.length && isWhitespace(xml.charCodeAt(index))) {
        index += 1;
      }

      if (name.length === 0 || index >= xml.length || xml[index] !== ">") {
        malformed("The DOCX XML contains a malformed closing tag.");
      }

      const open = stack.pop();

      if (open !== name) {
        malformed("The DOCX XML has mismatched closing tags.");
      }

      index += 1;
      continue;
    }

    // Start tag.
    index += 1;

    const nameStart = index;

    while (index < xml.length && isNameCharacter(xml.charCodeAt(index))) {
      index += 1;
    }

    const name = xml.slice(nameStart, index);

    if (name.length === 0) {
      malformed("The DOCX XML contains a malformed opening tag.");
    }

    if (stack.length === 0) {
      if (rootSeen) {
        malformed("The DOCX XML has more than one root element.");
      }

      rootSeen = true;
    }

    elementCount += 1;

    if (elementCount > MAX_DOCX_XML_ELEMENTS) {
      xmlLimit(`The DOCX XML may contain at most ${MAX_DOCX_XML_ELEMENTS} elements.`);
    }

    const attributes = new Set<string>();
    let attributesForElement = 0;
    let selfClosing = false;
    let closed = false;

    while (index < xml.length) {
      while (index < xml.length && isWhitespace(xml.charCodeAt(index))) {
        index += 1;
      }

      if (index >= xml.length) {
        malformed("The DOCX XML opening tag is truncated.");
      }

      if (xml[index] === ">") {
        closed = true;
        index += 1;
        break;
      }

      if (xml[index] === "/") {
        if (xml[index + 1] !== ">") {
          malformed("The DOCX XML opening tag is malformed.");
        }

        closed = true;
        selfClosing = true;
        index += 2;
        break;
      }

      const attributeStart = index;

      while (index < xml.length && isNameCharacter(xml.charCodeAt(index))) {
        index += 1;
      }

      const attributeName = xml.slice(attributeStart, index);

      if (attributeName.length === 0) {
        malformed("The DOCX XML contains a malformed attribute.");
      }

      if (attributes.has(attributeName)) {
        malformed("The DOCX XML contains a duplicate attribute.");
      }

      attributes.add(attributeName);
      attributesForElement += 1;
      attributeCount += 1;

      if (attributesForElement > MAX_DOCX_XML_ATTRIBUTES_PER_ELEMENT) {
        xmlLimit(
          `A DOCX XML element may have at most ${MAX_DOCX_XML_ATTRIBUTES_PER_ELEMENT} attributes.`,
        );
      }

      if (attributeCount > MAX_DOCX_XML_ATTRIBUTES) {
        xmlLimit(`The DOCX XML may contain at most ${MAX_DOCX_XML_ATTRIBUTES} attributes.`);
      }

      while (index < xml.length && isWhitespace(xml.charCodeAt(index))) {
        index += 1;
      }

      if (index >= xml.length || xml[index] !== "=") {
        malformed("The DOCX XML contains an attribute without a value.");
      }

      index += 1;

      while (index < xml.length && isWhitespace(xml.charCodeAt(index))) {
        index += 1;
      }

      if (index >= xml.length || (xml[index] !== '"' && xml[index] !== "'")) {
        malformed("The DOCX XML contains an unquoted attribute value.");
      }

      const quote = xml[index];
      const valueStart = index + 1;
      const valueEnd = xml.indexOf(quote, valueStart);

      if (valueEnd === -1) {
        malformed("The DOCX XML contains an unterminated attribute value.");
      }

      const value = xml.slice(valueStart, valueEnd);

      if (value.includes("<")) {
        malformed("The DOCX XML contains an invalid attribute value.");
      }

      validateTextEntities(value, 0, value.length);
      index = valueEnd + 1;
    }

    if (!closed) {
      malformed("The DOCX XML opening tag is truncated.");
    }

    if (selfClosing) {
      continue;
    }

    stack.push(name);

    if (stack.length > MAX_DOCX_XML_DEPTH) {
      xmlLimit(`The DOCX XML may nest at most ${MAX_DOCX_XML_DEPTH} elements.`);
    }
  }

  if (stack.length !== 0) {
    malformed("The DOCX XML has unclosed elements.");
  }

  if (!rootSeen) {
    malformed("The DOCX XML has no root element.");
  }
}
