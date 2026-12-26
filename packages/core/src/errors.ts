export type DomainErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "TOKEN_EXPIRED"
  | "TOKEN_REVOKED"
  | "INVALID_CREDENTIALS"
  | "EMAIL_ALREADY_EXISTS"
  | "USER_ISOLATION_DENIED"
  | "NOT_FOUND"
  | "RATE_LIMIT_EXCEEDED"
  | "EVAL_TOKEN_DISABLED"
  | "ALLERGEN_CONFLICT"
  | "ALLERGEN_DATA_UNCLEAR"
  | "DIET_VIOLATION"
  | "RESTAURANT_CLOSED"
  | "CITY_MISMATCH"
  | "CART_EMPTY"
  | "CART_RESTAURANT_MISMATCH"
  | "CONFIRMATION_REQUIRED"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_ALREADY_USED"
  | "CART_CHANGED_REPREVIEW_REQUIRED"
  | "HIGH_VALUE_RECONFIRM_REQUIRED"
  | "ORDER_NOT_CANCELLABLE"
  | "INVALID_QUANTITY";

export class DomainError extends Error {
  public readonly code: DomainErrorCode;
  public readonly httpStatus: number;
  public readonly details?: Record<string, unknown> | undefined;

  constructor(
    code: DomainErrorCode,
    message: string,
    httpStatus = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }

  toJSON(): { error: { code: DomainErrorCode; message: string; details?: Record<string, unknown> } } {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details !== undefined ? { details: this.details } : {}),
      },
    };
  }
}
