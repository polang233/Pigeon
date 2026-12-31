// 由 core/src/lib/image-product.mts 生成，请勿直接修改。
// 收件箱先校验内容再复制。只检查文件结构与尺寸，画面能否解码由应用预览核实，质量由用户验收。
import fs from 'node:fs';
import path from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
const MAX_BYTES = 32 * 1024 * 1024;
const size = (width, height) => width > 0 && height > 0 && width <= 16384 && height <= 16384 &&
    width * height <= 40_000_000 ? { width, height } : null;
function png(b) {
    if (b.length < 57 || b.readBigUInt64BE(0) !== 0x89504e470d0a1a0an)
        return null;
    let pos = 8, dims, stride, palette = false, interlaced = false;
    const parts = [];
    while (pos + 12 <= b.length && parts.length <= 8192) {
        const n = b.readUInt32BE(pos), end = pos + 8 + n;
        if (end + 4 > b.length || crc32(b.subarray(pos + 4, end)) !== b.readUInt32BE(end))
            return null;
        const key = b.toString('latin1', pos + 4, pos + 8);
        if (!dims) {
            if (key !== 'IHDR' || n !== 13)
                return null;
            dims = size(b.readUInt32BE(16), b.readUInt32BE(20));
            const bits = b[24], type = b[25], count = [1, 0, 3, 1, 2, 0, 4][type];
            if (!dims || !count || ![1, 2, 4, 8, 16].includes(bits) || (bits < 8 && type !== 0 && type !== 3) ||
                (type === 3 && bits === 16) || b[26] || b[27] || b[28] > 1)
                return null;
            stride = Math.ceil(dims.width * bits * count / 8) + 1;
            interlaced = b[28] === 1;
        }
        else if (key === 'IHDR')
            return null;
        else if (key === 'PLTE')
            palette = n > 0 && n % 3 === 0 && n <= 768;
        else if (key === 'IDAT')
            parts.push(b.subarray(pos + 8, end));
        else if (key === 'IEND') {
            if (n || !parts.length || (b[25] === 3 && !palette))
                return null;
            // 不解压超大图。超过保守阈值的图和交错图仍可交给原生预览进一步解码。
            const bytes = stride * dims.height;
            if (!interlaced && bytes <= MAX_BYTES) {
                const rows = inflateSync(Buffer.concat(parts), { maxOutputLength: bytes });
                if (rows.length !== bytes)
                    return null;
                for (let i = 0; i < bytes; i += stride)
                    if (rows[i] > 4)
                        return null;
            }
            return dims;
        }
        pos = end + 4;
    }
    return null;
}
function jpeg(b) {
    if (b.readUInt16BE(0) !== 0xffd8 || b.readUInt16BE(b.length - 2) !== 0xffd9)
        return null;
    let dims;
    for (let i = 2; i + 4 < b.length;) {
        if (b[i++] !== 0xff)
            return null;
        while (b[i] === 0xff)
            i++;
        const type = b[i++], len = b.readUInt16BE(i);
        if (len < 2 || i + len >= b.length)
            return null;
        if (type === 0xda)
            return len >= 6 && i + len + 2 < b.length ? dims : null;
        if (len >= 8 && [0xc0, 0xc1, 0xc2, 0xc3, 0xc9, 0xca].includes(type))
            dims = size(b.readUInt16BE(i + 5), b.readUInt16BE(i + 3));
        i += len;
    }
    return null;
}
function webp(b) {
    if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP' ||
        b.readUInt32LE(4) + 8 !== b.length)
        return null;
    for (let i = 12; i + 8 <= b.length;) {
        const key = b.toString('latin1', i, i + 4), n = b.readUInt32LE(i + 4);
        if (i + 8 + n > b.length)
            return null;
        if (key === 'VP8 ' && n > 10 && b.readUIntBE(i + 11, 3) === 0x9d012a)
            return size(b.readUInt16LE(i + 14) & 0x3fff, b.readUInt16LE(i + 16) & 0x3fff);
        if (key === 'VP8L' && n > 5 && b[i + 8] === 0x2f) {
            const v = b.readUInt32LE(i + 9);
            return size(1 + (v & 0x3fff), 1 + ((v >>> 14) & 0x3fff));
        }
        i += 8 + n + (n & 1);
    }
    return null;
}
export function imageProduct(file) {
    const ext = path.extname(file).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext))
        return null;
    let fd;
    try {
        const info = fs.lstatSync(file);
        if (!info.isFile() || info.nlink !== 1 || info.size < 24 || info.size > MAX_BYTES)
            return null;
        fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const opened = fs.fstatSync(fd);
        if (info.dev !== opened.dev || info.ino !== opened.ino || opened.size !== info.size || !opened.isFile())
            return null;
        const b = Buffer.alloc(info.size);
        if (fs.readSync(fd, b, 0, b.length, 0) !== b.length)
            return null;
        const dims = ext === '.png' ? png(b) : ext === '.webp' ? webp(b) : ext === '.gif'
            ? (/^GIF8[79]a/.test(b.toString('latin1', 0, 6)) && b.at(-1) === 0x3b && b.includes(0x2c, 13) && size(b.readUInt16LE(6), b.readUInt16LE(8)))
            : jpeg(b);
        return dims ? { name: path.basename(file), format: ext.slice(1), ...dims } : null;
    }
    catch {
        return null;
    }
    finally {
        if (fd !== undefined)
            fs.closeSync(fd);
    }
}
