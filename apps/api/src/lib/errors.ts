/** An error the person can act on. `message` is shown to them as it is. */
export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}
export const notFound = (what: string) => new AppError(404, 'not_found', `We couldn't find that ${what}.`);
export const forbidden = (message = "Your account can't do that.") => new AppError(403, 'forbidden', message);
export const conflict = (code: string, message: string, details?: unknown) => new AppError(409, code, message, details);
export const invalid = (code: string, message: string) => new AppError(422, code, message);
