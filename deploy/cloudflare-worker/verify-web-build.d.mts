export interface VerifyWebBuildOptions {
  distDir?: string;
  expectedConvexUrl?: string;
  wranglerPath?: string | null;
  envName?: string;
}

export interface VerifyWebBuildResult {
  ok: boolean;
  errors: string[];
  expectedConvexUrl: string | null;
  wranglerSiteUrl?: string | null;
  assets: string[];
}

export function parseWranglerVars(
  tomlText: string,
  envName?: string,
): Record<string, string>;

export function normalizeConvexCloudUrl(
  raw: string | undefined | null,
): { ok: true; origin: string; slug: string } | { ok: false; error: string };

export function verifyWebBuild(
  options?: VerifyWebBuildOptions,
): VerifyWebBuildResult;
