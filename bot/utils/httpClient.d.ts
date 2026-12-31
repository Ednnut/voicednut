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

export declare function get<TResponse = unknown>(ctx: unknown, url: string, options?: ApiRequestOptions & { responseSchema?: ApiRuntimeSchema<TResponse> }): Promise<AxiosResponse<TResponse>>;
export declare function post<TRequest = unknown, TResponse = unknown>(ctx: unknown, url: string, data: TRequest, options?: ApiRequestOptions & { requestSchema?: ApiRuntimeSchema<TRequest>; responseSchema?: ApiRuntimeSchema<TResponse> }): Promise<AxiosResponse<TResponse>>;
export declare function put<TRequest = unknown, TResponse = unknown>(ctx: unknown, url: string, data: TRequest, options?: ApiRequestOptions & { requestSchema?: ApiRuntimeSchema<TRequest>; responseSchema?: ApiRuntimeSchema<TResponse> }): Promise<AxiosResponse<TResponse>>;
export declare function del<TResponse = unknown>(ctx: unknown, url: string, options?: ApiRequestOptions & { responseSchema?: ApiRuntimeSchema<TResponse> }): Promise<AxiosResponse<TResponse>>;
export declare function request<TRequest = unknown, TResponse = unknown>(method: 'get' | 'post' | 'put' | 'patch' | 'delete', ctx: unknown, url: string, data: TRequest, options?: ApiRequestOptions & { requestSchema?: ApiRuntimeSchema<TRequest>; responseSchema?: ApiRuntimeSchema<TResponse> }): Promise<AxiosResponse<TResponse>>;
export declare function withRetry<T>(fn: () => Promise<T>, options?: ApiRetryOptions): Promise<T>;
export declare function withCircuitBreaker<T>(url: string, operation: () => Promise<T>): Promise<T>;
export declare function resetCircuitBreakers(): void;
export declare function getRequestId(error: unknown): string | null;
export declare function getUserMessage(error: unknown, fallback?: string): string;
export declare function getRetryOptions(method: string, retry?: ApiRetryOptions): ApiRetryOptions | undefined;
