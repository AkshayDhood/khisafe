import type { GmailMessagePart } from './gmailApi';

const STUB_PLAIN_TEXT_PATTERN =
  /^(?:please\s+)?(?:view\s+this\s+(?:email|message)\s+in\s+(?:your\s+)?browser|this\s+(?:email|message)\s+requires\s+(?:an\s+)?html|enable\s+html|click\s+here\s+to\s+view)/i;
const TRACKING_URL_PATTERN = /https?:\/\/[^\s<>"{}|\\^`[\]]{40,}/gi;
const SHORT_URL_PATTERN =
  /https?:\/\/(?:click|track|links?|u\d+|t|go|email)\.[A-Za-z0-9.-]+\/[^\s<>"{}|\\^`[\]]+/gi;
const FOOTER_CUTOFF_PATTERN =
  /^\s*(?:please\s+do\s+not\s+reply\s+to\s+this\s+(?:auto-?generated\s+)?(?:email|mail|message)|this\s+is\s+an?\s+auto-?generated\s+(?:email|mail|message)|unsubscribe|to\s+unsubscribe|privacy\s+policy|terms\s+(?:and|&)\s+conditions|disclaimer\s*:|confidentiality\s+notice)\b/i;

/**
 * Decodes RFC 2047 encoded email headers (e.g., `=?UTF-8?B?...?=` or `=?UTF-8?Q?...?=`).
 */
export function decodeMimeHeader(value: string): string {
  if (!value || !value.includes('=?')) return value;
  return value.replace(
    /=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi,
    (fullMatch, _charset: string, encoding: string, encodedText: string) => {
      try {
        if (encoding.toUpperCase() === 'B') {
          return decodeBase64Url(encodedText);
        }
        return decodeQuotedPrintable(encodedText.replace(/_/g, ' '));
      } catch {
        return fullMatch;
      }
    },
  );
}

/**
 * Extracts and normalizes readable text from a Gmail MIME payload.
 *
 * Unlike naive plain-text-first extractors, this falls back to HTML whenever plain text is
 * missing, trivially short, or a "view in browser / HTML required" stub.
 */
export function extractEmailMessageText(
  payload: GmailMessagePart | undefined,
  maxBytes: number,
): string {
  const parts: { plain: string[]; html: string[] } = { plain: [], html: [] };
  collectTextParts(payload, parts, maxBytes);

  const plainJoined = parts.plain
    .map((chunk) => normalizeExtractedText(chunk))
    .filter(Boolean)
    .join('\n')
    .trim();

  const htmlJoined = parts.html
    .map((chunk) => normalizeExtractedText(stripHtmlToText(chunk)))
    .filter(Boolean)
    .join('\n')
    .trim();

  if (plainJoined && !isStubPlainText(plainJoined)) {
    return plainJoined;
  }
  return htmlJoined || plainJoined;
}

function isStubPlainText(text: string): boolean {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length < 25) return true;
  if (compact.length < 180 && STUB_PLAIN_TEXT_PATTERN.test(compact)) return true;
  return false;
}

function collectTextParts(
  part: GmailMessagePart | undefined,
  output: { plain: string[]; html: string[] },
  maxBytes: number,
): void {
  if (!part || part.filename?.trim()) return;
  const declaredSize = part.body?.size;
  if (typeof declaredSize === 'number' && declaredSize > maxBytes) return;

  const mimeType = part.mimeType?.toLowerCase();
  if ((mimeType === 'text/plain' || mimeType === 'text/html') && part.body?.data) {
    const transferEncoding = getPartHeader(part, 'content-transfer-encoding').toLowerCase();
    const rawDecoded = decodeBase64Url(part.body.data);
    if (rawDecoded.length > maxBytes) return;
    const content =
      transferEncoding === 'quoted-printable' ? decodeQuotedPrintable(rawDecoded) : rawDecoded;
    if (content) {
      (mimeType === 'text/plain' ? output.plain : output.html).push(content);
    }
  }
  for (const child of part.parts ?? []) {
    collectTextParts(child, output, maxBytes);
  }
}

function getPartHeader(part: GmailMessagePart, name: string): string {
  return (
    part.headers?.find((header) => header.name?.toLowerCase() === name.toLowerCase())?.value ?? ''
  );
}

export function decodeBase64Url(value: string): string {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/g, '');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes: number[] = [];
  let buffer = 0;
  let bitCount = 0;
  for (const character of normalized) {
    const digit = alphabet.indexOf(character);
    if (digit < 0) continue;
    buffer = (buffer << 6) | digit;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      bytes.push((buffer >> bitCount) & 0xff);
    }
  }
  return decodeUtf8Bytes(bytes);
}

function decodeQuotedPrintable(value: string): string {
  const unfolded = value.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let index = 0; index < unfolded.length; index += 1) {
    const ch = unfolded[index];
    if (ch === '=' && index + 2 < unfolded.length) {
      const hex = unfolded.slice(index + 1, index + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        index += 2;
        continue;
      }
    }
    bytes.push(unfolded.charCodeAt(index) & 0xff);
  }
  return decodeUtf8Bytes(bytes);
}

function decodeUtf8Bytes(bytes: number[]): string {
  const escaped = bytes.map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('');
  try {
    return decodeURIComponent(escaped);
  } catch {
    return bytes.map((byte) => String.fromCharCode(byte)).join('');
  }
}

export function stripHtmlToText(value: string): string {
  const cleaned = value
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(
      /<(?:head|script|style|noscript|svg|title)\b[^>]*>[\s\S]*?<\/(?:head|script|style|noscript|svg|title)\s*>/gi,
      ' ',
    )
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h[1-6]|table|section|article|header|footer|blockquote)\s*>/gi, '\n')
    .replace(/<(?:p|div|tr|li|h[1-6]|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(?:td|th)\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  return decodeHtmlEntities(cleaned);
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    ensp: ' ',
    emsp: ' ',
    thinsp: ' ',
    quot: '"',
    rupee: '₹',
    ndash: '-',
    mdash: '-',
    rsquo: "'",
    lsquo: "'",
    rdquo: '"',
    ldquo: '"',
    middot: ' ',
    bull: ' ',
    copy: '',
    reg: '',
  };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] !== '#') {
      const mapped = named[code.toLowerCase()];
      return mapped !== undefined ? mapped : entity;
    }
    const isHex = code[1]?.toLowerCase() === 'x';
    const number = Number.parseInt(code.slice(isHex ? 2 : 1), isHex ? 16 : 10);
    return Number.isFinite(number) && number > 0 && number <= 0x10ffff
      ? String.fromCodePoint(number)
      : entity;
  });
}

function normalizeExtractedText(value: string): string {
  const withoutUrls = value
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(SHORT_URL_PATTERN, ' ')
    .replace(TRACKING_URL_PATTERN, ' ');

  const lines = withoutUrls
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);

  const output: string[] = [];
  for (const line of lines) {
    // Stop at pure disclaimer/unsubscribe boilerplate only after we already have message content.
    if (output.length > 0 && FOOTER_CUTOFF_PATTERN.test(line)) {
      break;
    }
    output.push(line);
  }
  return output.join('\n').trim();
}
