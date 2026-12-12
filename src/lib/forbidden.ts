/** Thrown when the signed-in person may not do what they asked; server actions turn it into a plain refusal. */
export class ForbiddenError extends Error {
  constructor(message = "forbidden") {
    super(message);
  }
}
