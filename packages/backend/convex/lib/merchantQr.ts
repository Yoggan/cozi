const prefix = "cozi:merchant:";

export function merchantQr(token: string) {
  return prefix + token;
}

export function readMerchantQr(value: string) {
  return /^cozi:merchant:([a-f0-9]{32})$/.exec(value)?.[1] ?? null;
}
