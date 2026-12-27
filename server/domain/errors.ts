export type Code = 'BAD_INPUT' | 'UNAUTHORIZED' | 'NOT_FOUND' | 'CONFLICT' | 'BLOCKED' | 'CLOSED' | 'CONFIRMATION' | 'HIGH_VALUE';
export class AppError extends Error {
  constructor(public code: Code, message: string) { super(message); }
  get status() { return ({ BAD_INPUT: 400, UNAUTHORIZED: 401, NOT_FOUND: 404, CONFLICT: 409, BLOCKED: 422, CLOSED: 409, CONFIRMATION: 409, HIGH_VALUE: 409 } as const)[this.code]; }
}
