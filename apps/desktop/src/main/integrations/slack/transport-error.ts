/** Apart from the transport, so telling its failures apart never loads the Slack SDK. */
export class SlackTransportError extends Error {
  constructor(
    readonly kind: 'rejected' | 'uncertain' | 'rate_limit',
    message: string,
    readonly retryAfter = 0,
  ) {
    super(message)
  }
}
