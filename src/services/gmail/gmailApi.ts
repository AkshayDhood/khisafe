import { GoogleApiClient, GoogleApiError } from '../../core/google/googleApiClient';
import { getGmailAllowedSenderDomains } from './gmailBankRegistry';

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GMAIL_LIST_PAGE_SIZE = 500;

export function buildGmailSupportedSendersQuery(afterEpochSeconds: number): string {
  const fromTerms = getGmailAllowedSenderDomains().map((domain) => `from:${domain}`);
  return `after:${afterEpochSeconds} -in:spam {${fromTerms.join(' ')}}`;
}

export type GmailMessagePart = {
  mimeType?: string;
  filename?: string;
  headers?: { name?: string; value?: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailMessagePart[];
};

export type GmailMessage = {
  id: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: GmailMessagePart;
};

type GmailMessageList = {
  messages?: { id: string }[];
  nextPageToken?: string;
};

export class GmailApi {
  constructor(private readonly api: GoogleApiClient) {}

  async listMessages(afterEpochSeconds: number, pageToken?: string): Promise<GmailMessageList> {
    const params = new URLSearchParams({
      q: buildGmailSupportedSendersQuery(afterEpochSeconds),
      includeSpamTrash: 'true',
      maxResults: String(GMAIL_LIST_PAGE_SIZE),
      fields: 'messages(id),nextPageToken',
    });
    if (pageToken) params.set('pageToken', pageToken);
    return this.api.requestJson<GmailMessageList>(`${GMAIL_API}/messages?${params.toString()}`);
  }

  async getMetadata(messageId: string): Promise<GmailMessage> {
    const params = new URLSearchParams({
      format: 'metadata',
      fields: 'id,labelIds,internalDate,payload(mimeType,headers(name,value))',
    });
    params.append('metadataHeaders', 'From');
    params.append('metadataHeaders', 'Subject');
    return this.api.requestJson<GmailMessage>(
      `${GMAIL_API}/messages/${encodeURIComponent(messageId)}?${params.toString()}`,
    );
  }

  async getFullMessage(messageId: string): Promise<GmailMessage> {
    const partLeaf = 'mimeType,filename,headers(name,value),body(data,size,attachmentId)';
    const partsMask = `parts(${partLeaf},parts(${partLeaf},parts(${partLeaf},parts(${partLeaf},parts(${partLeaf},parts(${partLeaf}))))))`;
    const params = new URLSearchParams({
      format: 'full',
      fields: `id,labelIds,internalDate,payload(${partLeaf},${partsMask})`,
    });
    return this.api.requestJson<GmailMessage>(
      `${GMAIL_API}/messages/${encodeURIComponent(messageId)}?${params.toString()}`,
    );
  }
}

export function isDeletedGmailMessageError(cause: unknown): boolean {
  return cause instanceof GoogleApiError && cause.category === 'not_found';
}

export function gmailHeader(message: GmailMessage, name: string): string {
  return (
    message.payload?.headers?.find((header) => header.name?.toLowerCase() === name.toLowerCase())
      ?.value ?? ''
  );
}

export function hasAttachmentOrNonTextPart(message: GmailMessage): boolean {
  return containsDisallowedPart(message.payload);
}

export function countInlineImages(message: GmailMessage): number {
  let count = 0;
  const walk = (part: GmailMessagePart | undefined): void => {
    if (!part) return;
    const mimeType = part.mimeType?.toLowerCase() ?? '';
    if (mimeType.startsWith('image/') && isHarmlessInlinePart(part)) count += 1;
    for (const child of part.parts ?? []) walk(child);
  };
  walk(message.payload);
  return count;
}

function isHarmlessInlinePart(part: GmailMessagePart): boolean {
  const mimeType = part.mimeType?.toLowerCase() ?? '';
  const disposition = part.headers
    ?.find((header) => header.name?.toLowerCase() === 'content-disposition')
    ?.value?.toLowerCase();
  if (disposition?.includes('attachment')) return false;
  const hasExplicitInline = disposition?.includes('inline') ?? false;
  const hasContentId = Boolean(
    part.headers?.some((header) => header.name?.toLowerCase() === 'content-id'),
  );
  if (mimeType.startsWith('image/')) {
    // Decorative bank logos and tracking pixels are typically inline or Content-ID images.
    return hasExplicitInline || hasContentId || !part.filename?.trim();
  }
  // Ignore harmless email CSS/signature/calendar-free inline text-like parts without attachment disposition.
  return mimeType === 'text/css' && !part.filename?.trim();
}

function containsDisallowedPart(part: GmailMessagePart | undefined): boolean {
  if (!part) return false;
  if (isHarmlessInlinePart(part)) {
    return (part.parts ?? []).some(containsDisallowedPart);
  }
  const disposition = part.headers?.find(
    (header) => header.name?.toLowerCase() === 'content-disposition',
  )?.value;
  if (disposition?.toLowerCase().includes('attachment')) return true;
  if (part.filename?.trim()) return true;
  if (part.body?.attachmentId) return true;
  const mimeType = part.mimeType?.toLowerCase();
  if (mimeType && !mimeType.startsWith('text/') && !mimeType.startsWith('multipart/')) {
    return true;
  }
  return (part.parts ?? []).some(containsDisallowedPart);
}
