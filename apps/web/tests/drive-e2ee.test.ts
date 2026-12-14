import { describe, expect, it } from 'vitest';
import {
  createE2eeCloudMeta,
  decryptReceiptBytes,
  decryptText,
  encryptReceiptBytes,
  encryptText,
  isE2eeEnvelope,
  isEncryptedReceiptBytes,
  parseE2eeCloudMeta,
  unlockWithPassphrase,
} from '../src/lib/drive-e2ee';

describe('Drive 端對端加密', () => {
  it('同步密碼可解鎖，錯誤密碼被拒絕，且 meta 不含明文', async () => {
    const { meta } = await createE2eeCloudMeta('correct horse battery');
    expect(JSON.stringify(meta)).not.toContain('correct horse');
    const parsed = parseE2eeCloudMeta(JSON.parse(JSON.stringify(meta)));
    expect(parsed).not.toBeNull();
    expect(await unlockWithPassphrase('correct horse battery', parsed!)).not.toBeNull();
    expect(await unlockWithPassphrase('wrong passphrase', parsed!)).toBeNull();
  });

  it('JSON 帳本加解密往返，並以檔名綁定防止檔案互換', async () => {
    const { key } = await createE2eeCloudMeta('passphrase-123');
    const plain = JSON.stringify({ entries: [{ id: 'a', amountCents: 12345 }] });
    const env = await encryptText(key, plain, 'vault-main.json');
    expect(isE2eeEnvelope(env)).toBe(true);
    expect(JSON.stringify(env)).not.toContain('12345');
    expect(await decryptText(key, env, 'vault-main.json')).toBe(plain);
    await expect(decryptText(key, env, 'vault-other.json')).rejects.toThrow();
  });

  it('收據位元組加解密往返並保留 contentType，竄改密文會失敗', async () => {
    const { key } = await createE2eeCloudMeta('passphrase-123');
    const data = new Uint8Array([1, 2, 3, 4, 5, 250, 251]);
    const sealed = await encryptReceiptBytes(key, data, 'image/png', 'lf_rcpt__x');
    expect(isEncryptedReceiptBytes(sealed)).toBe(true);
    expect(isEncryptedReceiptBytes(data)).toBe(false);
    const opened = await decryptReceiptBytes(key, sealed, 'lf_rcpt__x');
    expect(opened.contentType).toBe('image/png');
    expect(Array.from(opened.data)).toEqual(Array.from(data));

    const tampered = sealed.slice();
    tampered[tampered.length - 1] ^= 0xff;
    await expect(decryptReceiptBytes(key, tampered, 'lf_rcpt__x')).rejects.toThrow();
  });

  it('拒絕迭代次數異常的雲端 meta', async () => {
    const { meta } = await createE2eeCloudMeta('passphrase-123');
    expect(parseE2eeCloudMeta({ ...meta, iterations: 1 })).toBeNull();
    expect(parseE2eeCloudMeta({ ...meta, iterations: 999_999_999 })).toBeNull();
  });
});
