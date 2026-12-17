export interface BlocklistEntry {
  label: string;
  re: RegExp;
}

export interface PrepubFinding {
  category:
    | "secrets"
    | "private-host"
    | "tenant-id"
    | "personal-data"
    | "internal-path"
    | "internal-link"
    | "artifact";
  source: string;
  line: number;
  message: string;
}

export interface ScanOptions {
  blocklist?: BlocklistEntry[];
}

export interface RunPrepubOptions extends ScanOptions {
  root?: string;
  scanGit?: boolean;
  allCommits?: boolean;
  baseRef?: string;
  blocklistPath?: string;
  textFiles?: string[];
  assetDirs?: string[];
}

export interface PrepubResult {
  ok: boolean;
  filesScanned: number;
  gitRange: string | null;
  blocklistCount: number;
  findings: PrepubFinding[];
}

export function parseBlocklist(text: string): BlocklistEntry[];
export function loadBlocklist(
  repoRoot?: string,
  explicitPath?: string,
): { path: string | null; entries: BlocklistEntry[] };
export function scanText(
  text: string,
  source: string,
  options?: ScanOptions,
): PrepubFinding[];
export function extractAssetMetadataText(buf: Buffer, filename: string): string;
export function scanAssetDirectory(
  dirPath: string,
  options?: ScanOptions,
): PrepubFinding[];
export function scanTree(
  repoRoot: string,
  options?: ScanOptions,
): { filesScanned: number; findings: PrepubFinding[] };
export function scanGitMetadata(
  repoRoot: string,
  options?: ScanOptions & { allCommits?: boolean; baseRef?: string },
): { range: string; findings: PrepubFinding[] };
export function runPrepubCheck(options?: RunPrepubOptions): PrepubResult;
