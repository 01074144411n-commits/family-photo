// JPEG 사진 안에 저장된 촬영 일시(EXIF DateTimeOriginal)를 읽어요.
// 찍은 날짜가 없거나 JPEG가 아니면 null을 돌려줘요.
export async function readTakenAt(file) {
  try {
    const buf = await file.slice(0, 256 * 1024).arrayBuffer();
    const v = new DataView(buf);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
    let o = 2;
    while (o + 4 < v.byteLength) {
      const marker = v.getUint16(o);
      const len = v.getUint16(o + 2);
      if (marker === 0xffe1 && v.getUint32(o + 4) === 0x45786966) {
        const t = o + 10;
        const le = v.getUint16(t) === 0x4949;
        const u16 = (p) => v.getUint16(p, le);
        const u32 = (p) => v.getUint32(p, le);
        const readIFD = (ifd, want) => {
          const out = {};
          if (t + ifd + 2 > v.byteLength) return out;
          const n = u16(t + ifd);
          for (let i = 0; i < n; i++) {
            const e = t + ifd + 2 + i * 12;
            if (e + 12 > v.byteLength) break;
            const tag = u16(e);
            if (want.includes(tag)) out[tag] = { cnt: u32(e + 4), val: u32(e + 8) };
          }
          return out;
        };
        const str = (off, cnt) => {
          let s = "";
          for (let i = 0; i < cnt - 1 && t + off + i < v.byteLength; i++) s += String.fromCharCode(v.getUint8(t + off + i));
          return s;
        };
        const ifd0 = readIFD(u32(t + 4), [0x8769, 0x0132]);
        let s = null;
        if (ifd0[0x8769]) {
          const sub = readIFD(ifd0[0x8769].val, [0x9003, 0x9004]);
          const e = sub[0x9003] || sub[0x9004];
          if (e) s = str(e.val, e.cnt);
        }
        if (!s && ifd0[0x0132]) s = str(ifd0[0x0132].val, ifd0[0x0132].cnt);
        const m = s && s.match(/(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d)(?::(\d\d))?/);
        if (!m) return null;
        const d = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
        return isNaN(d) || d.getFullYear() < 1990 ? null : d;
      }
      if ((marker & 0xff00) !== 0xff00) break;
      o += 2 + len;
    }
  } catch (_) {}
  return null;
}
