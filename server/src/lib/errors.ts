export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what: string): AppError => new AppError(404, 'not_found', `${what} not found`);
export const conflict = (code: string, message: string, details?: unknown): AppError => new AppError(409, code, message, details);
export const badRequest = (code: string, message: string, details?: unknown): AppError => new AppError(400, code, message, details);
export const blocked = (code: string, message: string, details?: unknown): AppError => new AppError(423, code, message, details);
