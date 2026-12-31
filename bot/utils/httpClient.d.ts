import type { AxiosRequestConfig, AxiosResponse } from 'axios';

export interface ApiRuntimeSchema<T = unknown> {
  safeParse(value: unknown):
    | { success: true; data: T }
    | { success: false; error?: { issues?: Array<{ path?: unknown[] }> } };
}

export interface ApiRetryOptions {
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  retryOn?: (error: unknown) => boolean;
}

export interface ApiRequestOptions extends Omit<AxiosRequestConfig, 'data'> {
  admin?: boolean;
  retry?: ApiRetryOptions;
  requestSchema?: ApiRuntimeSchema;
  responseSchema?: ApiRuntimeSchema;
}

export declare function get(ctx: unknown, url: string, options?: ApiRequestOptions): Promise<AxiosResponse<any>>;
export declare function post(ctx: unknown, url: string, data: unknown, options?: ApiRequestOptions): Promise<AxiosResponse<any>>;
export declare function put(ctx: unknown, url: string, data: unknown, options?: ApiRequestOptions): Promise<AxiosResponse<any>>;
export declare function del(ctx: unknown, url: string, options?: ApiRequestOptions): Promise<AxiosResponse<any>>;
export declare function request(method: 'get' | 'post' | 'put' | 'patch' | 'delete', ctx: unknown, url: string, data: unknown, options?: ApiRequestOptions): Promise<AxiosResponse<any>>;
export declare function withRetry<T>(fn: () => Promise<T>, options?: ApiRetryOptions): Promise<T>;
export declare function getRequestId(error: unknown): string | null;
export declare function getUserMessage(error: unknown, fallback?: string): string;
export declare function getRetryOptions(method: string, retry?: ApiRetryOptions): ApiRetryOptions | undefined;
