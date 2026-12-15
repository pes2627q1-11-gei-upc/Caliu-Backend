// API's own error (#143). `code` (optional): stable error code so the app can react without
// depending on the text. `cause` (optional): internal detail (original error, Python status…) that only goes to the
// logs, never to the response. `isApiError` marks that we wrote the message and it can be shown.
export function httpError(status, message, code, cause) {
  const err = cause === undefined ? new Error(message) : new Error(message, { cause });
  return Object.assign(err, { status, isApiError: true }, code ? { errorCode: code } : {});
}
