export class AccountAlreadyExistsError extends Error {
  constructor(username) {
    super(`账号已存在：${username}`);
    this.name = "AccountAlreadyExistsError";
    this.code = "ACCOUNT_EXISTS";
  }
}

export class AccountNotFoundError extends Error {
  constructor(username) {
    super(`账号不存在：${username}`);
    this.name = "AccountNotFoundError";
    this.code = "ACCOUNT_NOT_FOUND";
  }
}
