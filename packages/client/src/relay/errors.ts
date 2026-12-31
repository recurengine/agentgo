/** RelayRequestError 是手机中继请求失败，携带 daemon 五位业务码（缺失表示非业务失败）。 */
export class RelayRequestError extends Error {
  constructor(
    message: string,
    readonly businessCode?: number,
  ) {
    super(message);
    this.name = 'RelayRequestError';
  }
}
