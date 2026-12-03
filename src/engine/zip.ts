/**
 * ZIP を作る（圧縮しない「格納」だけ）。連番画像を 1 つのファイルにまとめて保存するため。
 *
 * PNG・JPEG はもともと圧縮されているので、ZIP で縮めてもほとんど小さくならない。格納だけなら、
 * 各ファイルの前に頭（30 バイト＋名前）、最後に目次を書くだけで済む（外の部品を入れずに済む）。
 * 名前は ASCII にする（日本語の名前は、展開する道具によって化けるため）。合計 4GB までの形（ZIP64 は使わない）。
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/** DOS の日時（ZIP の頭に入れる）。 */
function dosTime(date: Date): { time: number; date: number } {
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

const LIMIT = 0xffffffff;

export class ZipWriter {
  private parts: BlobPart[] = [];
  private central: Uint8Array<ArrayBuffer>[] = [];
  private offset = 0;
  private count = 0;
  private readonly stamp: { time: number; date: number };

  constructor(now = new Date()) {
    this.stamp = dosTime(now);
  }

  /** ファイルを 1 つ足す（名前は ASCII）。 */
  add(name: string, data: Uint8Array<ArrayBuffer>): void {
    if (!/^[\x20-\x7e]+$/.test(name)) throw new Error('ZIP の名前は英数字にしてください');
    const nameBytes = new Uint8Array(new TextEncoder().encode(name));
    const crc = crc32(data);
    if (this.offset + 30 + nameBytes.length + data.length > LIMIT) throw new Error('ZIP が 4GB を超えます。範囲を短くするか、間隔をあけてください');
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // 展開に要る版
    local.setUint16(6, 0, true);
    local.setUint16(8, 0, true); // 格納（圧縮なし）
    local.setUint16(10, this.stamp.time, true);
    local.setUint16(12, this.stamp.date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);

    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0, true);
    dir.setUint16(10, 0, true);
    dir.setUint16(12, this.stamp.time, true);
    dir.setUint16(14, this.stamp.date, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, data.length, true);
    dir.setUint32(24, data.length, true);
    dir.setUint16(28, nameBytes.length, true);
    dir.setUint32(42, this.offset, true);
    const entry = new Uint8Array(46 + nameBytes.length);
    entry.set(new Uint8Array(dir.buffer), 0);
    entry.set(nameBytes, 46);
    this.central.push(entry);

    this.parts.push(local.buffer, nameBytes, data);
    this.offset += 30 + nameBytes.length + data.length;
    this.count += 1;
  }

  get size(): number {
    return this.offset;
  }

  /** 目次を書いて、ZIP のファイルにする。 */
  finish(): Blob {
    const dirSize = this.central.reduce((n, e) => n + e.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count, true);
    end.setUint16(10, this.count, true);
    end.setUint32(12, dirSize, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.central, end.buffer], { type: 'application/zip' });
  }
}
