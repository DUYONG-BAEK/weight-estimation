// JPEG EXIF에서 35mm 환산 초점거리(FocalLengthIn35mmFilm, 태그 0xA405)만 읽습니다. 실패하면 null.

export async function readFocal35(file) {
  try {
    const buf = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (buf.getUint16(0) !== 0xffd8) return null; // JPEG 아님(HEIC 등)
    let offset = 2;
    while (offset + 4 < buf.byteLength) {
      const marker = buf.getUint16(offset);
      const size = buf.getUint16(offset + 2);
      if (marker === 0xffe1 && buf.getUint32(offset + 4) === 0x45786966) return parseTiff(buf, offset + 10);
      if ((marker & 0xff00) !== 0xff00) return null;
      offset += 2 + size;
    }
  } catch {
    return null;
  }
  return null;
}

function parseTiff(buf, tiff) {
  const little = buf.getUint16(tiff) === 0x4949;
  const u16 = (o) => buf.getUint16(tiff + o, little);
  const u32 = (o) => buf.getUint32(tiff + o, little);
  const findTag = (ifd, tag) => {
    const count = u16(ifd);
    for (let i = 0; i < count; i++) {
      const entry = ifd + 2 + i * 12;
      if (u16(entry) === tag) return entry;
    }
    return null;
  };
  const exifPointer = findTag(u32(4), 0x8769);
  if (exifPointer === null) return null;
  const focal = findTag(u32(exifPointer + 8), 0xa405);
  if (focal === null) return null;
  const value = u16(focal + 8);
  return value > 0 ? value : null;
}

/** 35mm 환산 초점거리 → 픽셀 단위 초점거리 (35mm 필름 대각선 43.27mm 기준) */
export function focalPixelsFrom35(f35, width, height) {
  return (f35 / 43.27) * Math.hypot(width, height);
}

/** EXIF가 없을 때의 기본값: 스마트폰 기본 카메라(약 26mm 환산) */
export const DEFAULT_FOCAL_35 = 26;
