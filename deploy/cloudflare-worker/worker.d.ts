export interface WorkerEnv {
  CONVEX_SITE_URL?: string;
  CONVEX_CLOUD_URL?: string;
  ASSETS?: {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  };
}

export function isProxyPath(pathname: string): boolean;
export function isAuthPath(pathname: string): boolean;
export function isImmutableAssetPath(pathname: string): boolean;
export function resolveConvexSiteUrl(env: WorkerEnv | undefined): URL | null;
export function resolveConvexCloudOrigin(
  env: WorkerEnv | undefined,
  siteUrl: URL | null,
): string | null;
export function buildSpaCsp(cloudOrigin: string | null): string;

declare const worker: {
  fetch(request: Request, env: WorkerEnv): Promise<Response>;
};

export default worker;
