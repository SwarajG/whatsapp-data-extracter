export type MessageType =
  | 'normal'
  | 'system'
  | 'media_omitted'
  | 'deleted'
  | 'edited';

export interface RawMessage {
  lines: string[];
  startLineNumber: number;
}

export interface CleanMessage {
  messageId: string;       // `${isoTimestamp}_${startLineNumber}`
  timestamp: Date;
  sender: string;          // normalized, Unicode-stripped
  content: string;         // full text, multi-line joined with \n
  messageType: MessageType;
  isDeleted: boolean;
  isEdited: boolean;
  hasMedia: boolean;
  hasUrl: boolean;
  mentionedSenders: string[];
  rawContent: string;      // original before cleaning
}
