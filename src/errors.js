// An error a route can throw to answer with a status and { error, detail }.
//
//   throw new HttpError(404, 'not_found', 'no business pharm-pune-99');

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}