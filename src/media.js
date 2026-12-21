// A playlist or player may point at another host. Don't follow local paths or IP literals.
function mediaUrl(value, base) {
  let url = value.trim().replace(/[^\x00-\x7f]+/g, encodeURIComponent);
  if (url.startsWith('//')) url = 'https:' + url;
  if (base) url = new URL(url, base).href;
  const host = /^https?:\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?\//i.exec(url)?.[1];
  if (!host || /\.(local|localhost|internal)$/i.test(host) || /[\\\s]/.test(url)) {
    throw new Error('Invalid media URL');
  }
  return url;
}

async function sample(url, headers, offset = 0) {
  const res = await request(url, { ...headers, Range: `bytes=${offset}-${offset + 4095}` });
  const mime = res.headers.get('content-type') || '';
  if (/^(?:text\/html|application\/json)/i.test(mime)) throw new Error(`Not video: ${mime}`);
  // TV supplies arrayBuffer(); Mobile and Desktop only expose a UTF-8 string.
  let bytes, text = '';
  if (typeof res.arrayBuffer === 'function') {
    bytes = new Uint8Array(await res.arrayBuffer()).subarray(0, 4096);
    for (const byte of bytes) text += String.fromCharCode(byte);
  } else {
    text = (await res.text()).slice(0, 4096);
  }
  // Some CDNs label plain MPEG-TS as JPEG. Trust sync bytes, not the filename.
  const ts = text.startsWith('G') && (!bytes || bytes[188] === 0x47);
  if (!text || /^\s*<(?:!doctype|html)|^.PNG\r\n/i.test(text) || (!ts && /^image\//i.test(mime))) {
    throw new Error('Invalid media response');
  }
  const range = res.headers.get('content-range') || '';
  const size = res.status === 206 ? /\/(\d+)$/.exec(range)?.[1] : res.headers.get('content-length');
  return { bytes, text, size: Number(size) };
}

function minutes(seconds) {
  if (Number.isFinite(seconds) && seconds >= 30) return `${Math.round(seconds / 60)} min`;
}

async function inspectMp4(url, headers) {
  let { bytes, text, size } = await sample(url, headers);
  if (!text.slice(0, 32).includes('ftyp')) throw new Error('Missing MP4 header');
  const info = { url, size: size > 0 ? `${(size / 1048576).toFixed(1)} MiB` : undefined };
  if (!bytes) return info;

  // For non-faststart MP4, jump past mdat instead of downloading the video.
  const mdat = text.indexOf('mdat');
  if (!text.includes('moov') && mdat >= 4 && size) {
    const length = new DataView(bytes.buffer).getUint32(mdat - 4);
    const offset = mdat - 4 + length;
    if (length < 8 || offset >= size) return info;
    try {
      ({ bytes, text } = await sample(url, headers, offset));
    } catch (_) {
      return info; // Metadata is optional once the MP4 header was verified.
    }
  }
  if (!text.includes('moov')) return info;
  const view = new DataView(bytes.buffer);
  const movie = text.indexOf('mvhd');
  if (movie >= 0 && movie + 24 <= bytes.length && bytes[movie + 4] === 0) {
    info.duration = minutes(view.getUint32(movie + 20) / view.getUint32(movie + 16));
  }
  const track = text.indexOf('tkhd');
  const pos = track + (bytes[track + 4] === 1 ? 96 : 84);
  if (track >= 0 && pos + 4 <= bytes.length && text.includes('vide')) {
    const height = view.getUint16(pos);
    if (height > 0) info.quality = `${height}p`;
    if (/avc[13]/.test(text)) info.video = 'H.264';
    if (/hvc1|hev1/.test(text)) info.video = 'H.265';
  }
  return info;
}

// An SPS may straddle TS packets. Join payloads of the same PID without TS headers.
function videoPayload(text) {
  if (!text.startsWith('G')) return text;
  // Locate the video PES first: even the SPS start code can span two packets.
  const start = text.search(/\x00\x00\x01[\xe0-\xef\x67]/);
  if (start < 0) return '';
  let payload = '';
  const first = start - start % 188;
  const pid = i => (text.charCodeAt(i + 1) & 31) * 256 + text.charCodeAt(i + 2);
  for (let i = first; i + 4 < text.length; i += 188) {
    const flags = text.charCodeAt(i + 3);
    if (text[i] !== 'G' || pid(i) !== pid(first) || !(flags & 16)) continue;
    const offset = flags & 32 ? 5 + text.charCodeAt(i + 4) : 4;
    payload += text.slice(i + offset, i + 188);
  }
  return payload;
}

// Read progressive 4:2:0 AVC dimensions from an in-band SPS. Skip uncommon profiles.
function avcHeight(text) {
  const sps = /\x00\x00\x01\x67([\x42\x4d\x64][\s\S]{4,79})/.exec(videoPayload(text))?.[1];
  if (!sps) return;
  const data = sps.replace(/\x00\x00\x03/g, '\0\0');
  let bit = 24;
  function read() {
    if (bit >= data.length * 8) throw new Error('Short SPS');
    return (data.charCodeAt(bit >> 3) >> (7 - (bit++ & 7))) & 1;
  }
  function ue() {
    let zeros = 0, value = 1;
    while (!read()) if (++zeros > 15) throw new Error('Invalid SPS');
    while (zeros--) value = value * 2 + read();
    return value - 1;
  }
  try {
    ue(); // seq_parameter_set_id
    if (data.charCodeAt(0) === 100) {
      if (ue() !== 1) return;
      ue(); ue(); read();
      if (read()) return; // Custom scaling matrices.
    }
    ue();
    const order = ue();
    if (order === 0) ue();
    else if (order !== 2) return;
    ue(); read(); ue(); // Reference count, gaps flag, width.
    let height = (ue() + 1) * 16;
    if (!read()) return; // Interlaced.
    read();
    if (read()) {
      ue(); ue();
      height -= 2 * (ue() + ue());
    }
    if (height >= 144 && height <= 4320) return height;
  } catch (_) {
    return undefined;
  }
}

async function playlist(url, headers) {
  const response = await request(url, headers);
  const text = (await response.text()).trim();
  if (!text.startsWith('#EXTM3U')) throw new Error('Invalid HLS playlist');
  return { url: response.url || url, text };
}

async function inspectMedia(value, type, headers) {
  const url = mediaUrl(value);
  if (type === 'mp4') return inspectMp4(url, headers);
  let list = await playlist(url, headers);
  const info = { url };
  const variant = /^#EXT-X-STREAM-INF:([^\r\n]+)\r?\n([^#\r\n]+)/m.exec(list.text);
  if (variant) {
    const resolution = /RESOLUTION=\d+x(\d+)/i.exec(variant[1]);
    if (resolution) info.quality = `${resolution[1]}p (清单)`;
    const child = mediaUrl(variant[2], list.url);
    // Keep adaptive masters and external audio/subtitle groups intact.
    if (!list.text.includes('#EXT-X-MEDIA:') && list.text.lastIndexOf('#EXT-X-STREAM-INF:') === variant.index) {
      info.url = child;
    }
    list = await playlist(child, headers);
  }
  const segments = list.text.split(/\r?\n/).filter(line => line && !line.startsWith('#'));
  if (!segments.length || !list.text.includes('#EXTINF:')) throw new Error('Empty HLS playlist');
  const segment = mediaUrl(segments[0], list.url);
  const { text, bytes } = await sample(segment, headers);
  if (list.text.includes('#EXT-X-ENDLIST')) {
    const durations = list.text.match(/^#EXTINF:[\d.]+/gm) || [];
    info.duration = minutes(durations.reduce((sum, line) => sum + Number(line.slice(8)), 0));
  }
  if (!/#EXT-X-KEY:.*METHOD=(?!NONE)/.test(list.text)) {
    if (/\x00\x00\x01\x67|x264 - core/.test(text)) info.video = 'H.264';
    else if (/\x00\x00\x01\x42\x01|x265 -/.test(text)) info.video = 'H.265';
    // MPEG-TS program map: AVC/HEVC followed by an AAC elementary stream.
    if (/[\x1b\x24][\xe0-\xff\ufffd].[\xf0\ufffd]\x00\x0f[\xe0-\xff\ufffd]/.test(text)) info.audio = 'AAC';
    const height = bytes && avcHeight(text);
    if (height) {
      info.quality = `${height}p`;
      info.video = 'H.264';
    }
  }
  return info;
}
