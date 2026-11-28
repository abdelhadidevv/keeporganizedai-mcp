export function extensionOrigin(): string {
  const devId = process.env.NODE_ENV === 'development' && process.env.KEEPORGANIZEDAI_EXTENSION_ID;
  if (devId && !/^[a-p]{32}$/.test(devId)) throw Error('Invalid development extension ID.');
  return `chrome-extension://${devId || 'ejcmcpeohpjbipdfhpmfohpdefgbdfpl'}`;
}
