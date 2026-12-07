/**
 * A request the far side answered with a non-success status, keeping that status.
 *
 * Callers that react differently to different statuses need it as a number. A refusal (401/403)
 * is a standing access decision, while a 500 is an outage, and parsing the status back out of a
 * message to tell them apart breaks the first time someone rewords the message.
 */
export class HttpStatusError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'HttpStatusError';
  }
}

/** Whether an error is the far side refusing the caller (401 or 403), as opposed to failing. */
export function isAccessRefused(error: unknown): boolean {
  return error instanceof HttpStatusError && (error.status === 401 || error.status === 403);
}
