export interface WikiFileEntry {
  path: string;
  size: number;
  modifiedAt: string;
}

export interface WikiTree {
  root: string;
  files: WikiFileEntry[];
  truncated: boolean;
}

export type WikiFilePreview =
  | { kind: 'text'; text: string; size: number; modifiedAt: string }
  | { kind: 'image'; mimeType: string; base64: string; size: number; modifiedAt: string }
  | { kind: 'binary' | 'too-large'; size: number; modifiedAt: string };
