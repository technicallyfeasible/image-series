import fs from "node:fs";
import path from "node:path";

export function readText(filename) {
    return fs.readFileSync(filename, "utf8").trim();
}

export function readImageDataUrl(filename) {
    const ext = path.extname(filename).toLowerCase();

    const mimeTypes = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp"
    };

    const mime = mimeTypes[ext];

    if (!mime) {
        throw new Error(`Unsupported image format: ${filename}`);
    }

    const data = fs.readFileSync(filename);

    return `data:${mime};base64,${data.toString("base64")}`;
}

export function getImageDimensions(
    orientation,
    longEdge,
    aspectRatio
) {
    const [ratioWidth, ratioHeight] =
        aspectRatio.split(":").map(Number);

    if (
        !Number.isFinite(ratioWidth) ||
        !Number.isFinite(ratioHeight) ||
        ratioWidth <= 0 ||
        ratioHeight <= 0
    ) {
        throw new Error(`Invalid aspect ratio: ${aspectRatio}`);
    }

    const ratio = Math.max(
        ratioWidth / ratioHeight,
        ratioHeight / ratioWidth
    );

    const shortEdge = Math.floor(
        (longEdge / ratio) / 16
    ) * 16;

    const landscape = orientation === "landscape";

    return {
        width: landscape ? longEdge : shortEdge,
        height: landscape ? shortEdge : longEdge
    };
}

function jpegMetadata(buffer) {
    let offset = 2;
    let width = 0;
    let height = 0;
    let exifOrientation = 1;

    while (offset < buffer.length) {
        if (buffer[offset] !== 0xff) {
            offset++;
            continue;
        }

        while (buffer[offset] === 0xff) offset++;
        const marker = buffer[offset++];
        if (marker === 0xd9 || marker === 0xda) break;
        if ([0x01, 0xd8, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7].includes(marker)) {
            continue;
        }
        if (offset + 2 > buffer.length) break;

        const segmentLength = buffer.readUInt16BE(offset);
        const dataStart = offset + 2;
        const dataEnd = offset + segmentLength;
        if (segmentLength < 2 || dataEnd > buffer.length) break;

        if (
            marker === 0xe1 &&
            buffer.toString("ascii", dataStart, dataStart + 6) === "Exif\0\0"
        ) {
            const tiffStart = dataStart + 6;
            const byteOrder = buffer.toString("ascii", tiffStart, tiffStart + 2);
            const littleEndian = byteOrder === "II";
            const read16 = position => littleEndian
                ? buffer.readUInt16LE(position)
                : buffer.readUInt16BE(position);
            const read32 = position => littleEndian
                ? buffer.readUInt32LE(position)
                : buffer.readUInt32BE(position);

            if (
                (littleEndian || byteOrder === "MM") &&
                tiffStart + 8 <= dataEnd &&
                read16(tiffStart + 2) === 42
            ) {
                const ifdStart = tiffStart + read32(tiffStart + 4);
                if (ifdStart + 2 <= dataEnd) {
                    const entryCount = read16(ifdStart);
                    for (let index = 0; index < entryCount; index++) {
                        const entry = ifdStart + 2 + index * 12;
                        if (entry + 12 > dataEnd) break;
                        if (read16(entry) === 0x0112) {
                            exifOrientation = read16(entry + 8);
                            break;
                        }
                    }
                }
            }
        }

        if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
            if (dataStart + 5 <= dataEnd) {
                height = buffer.readUInt16BE(dataStart + 1);
                width = buffer.readUInt16BE(dataStart + 3);
            }
        }

        offset = dataEnd;
    }

    if (exifOrientation >= 5 && exifOrientation <= 8) {
        [width, height] = [height, width];
    }
    return { width, height };
}

export function getImageOrientation(filename) {
    const buffer = fs.readFileSync(filename);
    let width = 0;
    let height = 0;

    if (
        buffer.length >= 24 &&
        buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    ) {
        width = buffer.readUInt32BE(16);
        height = buffer.readUInt32BE(20);
    } else if (
        buffer.length >= 12 &&
        buffer[0] === 0xff && buffer[1] === 0xd8
    ) {
        ({ width, height } = jpegMetadata(buffer));
    } else if (
        buffer.length >= 30 &&
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WEBP"
    ) {
        const chunkType = buffer.toString("ascii", 12, 16);
        if (chunkType === "VP8X") {
            width = 1 + buffer.readUIntLE(24, 3);
            height = 1 + buffer.readUIntLE(27, 3);
        } else if (chunkType === "VP8 ") {
            width = buffer.readUInt16LE(26) & 0x3fff;
            height = buffer.readUInt16LE(28) & 0x3fff;
        } else if (chunkType === "VP8L" && buffer[20] === 0x2f) {
            width = 1 + buffer[21] + ((buffer[22] & 0x3f) << 8);
            height = 1 + ((buffer[22] >> 6) & 0x03) + (buffer[23] << 2) + ((buffer[24] & 0x0f) << 10);
        }
    }

    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
        throw new Error(`Could not read image dimensions: ${filename}`);
    }

    return width >= height ? "landscape" : "portrait";
}

export function validateDimensions(width, height) {
    if (
        width % 16 !== 0 ||
        height % 16 !== 0
    ) {
        throw new Error("Image dimensions must be multiples of 16.");
    }

    const pixels = width * height;

    if (pixels < 655360 || pixels > 8294400) {
        throw new Error(
            `Unsupported pixel count: ${width}x${height}`
        );
    }

    if (Math.max(width, height) > 3840) {
        throw new Error("Maximum image edge is 3840 pixels.");
    }
}

function normalizeImageFormat(format) {
    const value = String(format || "").toLowerCase().replace(/^\./, "");

    if (value === "jpg") return "jpg";
    if (value === "jpeg") return "jpeg";
    if (value === "png") return "png";
    if (value === "webp") return "webp";

    throw new Error(`Unsupported image format: ${format}`);
}

// Identify the actual encoding from the file signature. MIME type is used
// only as a fallback for formats whose bytes cannot be identified.
export function detectImageFormat(buffer, mimeType = null) {
    if (!Buffer.isBuffer(buffer)) {
        throw new Error("Image data must be a Buffer.");
    }

    if (
        buffer.length >= 8 &&
        buffer.subarray(0, 8).equals(
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        )
    ) {
        return "png";
    }

    if (
        buffer.length >= 3 &&
        buffer[0] === 0xff &&
        buffer[1] === 0xd8 &&
        buffer[2] === 0xff
    ) {
        return "jpeg";
    }

    if (
        buffer.length >= 12 &&
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WEBP"
    ) {
        return "webp";
    }

    const mimeFormats = {
        "image/png": "png",
        "image/jpeg": "jpeg",
        "image/jpg": "jpeg",
        "image/webp": "webp"
    };

    const fromMime = mimeFormats[
        String(mimeType || "").split(";")[0].trim().toLowerCase()
    ];

    if (fromMime) return fromMime;

    throw new Error(
        "Could not determine the returned image format from its file signature or MIME type."
    );
}

export function outputFilename(folder, number, format) {
    const prefix = path.basename(folder);
    const extension = normalizeImageFormat(format);

    return path.join(
        folder,
        `${prefix} ${String(number).padStart(3, "0")}.${extension}`
    );
}

export function formatDuration(milliseconds) {
    const durationMs = Math.max(0, milliseconds);
    if (durationMs < 1000) {
        return `${Math.round(durationMs)} ms`;
    }

    const totalSeconds = durationMs / 1000;
    if (totalSeconds < 60) {
        return `${totalSeconds.toFixed(1)} s`;
    }

    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds - minutes * 60;
    if (minutes < 60) {
        return `${minutes}m ${seconds.toFixed(1)}s`;
    }

    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return `${hours}h ${remainingMinutes}m ${seconds.toFixed(1)}s`;
}

export function formatDurationStatistics(label, durations, unit = "images") {
    if (durations.length === 0) {
        return `${label} duration statistics unavailable: no new ${unit} were completed.`;
    }

    const sorted = [...durations].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 0
        ? (sorted[middle - 1] + sorted[middle]) / 2
        : sorted[middle];
    const countUnit = sorted.length === 1
        ? unit.replace(/s$/, "")
        : unit;

    return `${label} durations (${sorted.length} ${countUnit}): ` +
        `min ${formatDuration(sorted[0])}, ` +
        `median ${formatDuration(median)}, ` +
        `max ${formatDuration(sorted[sorted.length - 1])}.`;
}

// Look for the same image basename using all supported image extensions.
// This lets resume and continuity work when a provider returns a format
// different from IMAGE_FORMAT.
export function findExistingImageFile(filename) {
    const parsed = path.parse(filename);
    const preferred = parsed.ext
        ? parsed.ext.slice(1).toLowerCase()
        : null;

    const extensions = [
        preferred,
        "png",
        "jpg",
        "jpeg",
        "webp"
    ].filter((value, index, array) => value && array.indexOf(value) === index);

    for (const extension of extensions) {
        const candidate = path.join(
            parsed.dir,
            `${parsed.name}.${extension}`
        );

        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }

    return null;
}

// Change the extension to match the actual bytes. If overwrite is disabled,
// select the next unused version for that actual format.
export function filenameForActualFormat(filename, actualFormat, overwrite) {
    const parsed = path.parse(filename);
    const extension = normalizeImageFormat(actualFormat);
    const target = path.join(parsed.dir, `${parsed.name}.${extension}`);

    if (overwrite || !fs.existsSync(target)) {
        return target;
    }

    let suffix = 2;
    let candidate;

    do {
        candidate = path.join(
            parsed.dir,
            `${parsed.name}_${suffix}.${extension}`
        );
        suffix++;
    } while (fs.existsSync(candidate));

    return candidate;
}

export function rerenderOutputFilename(folder, number, format, overwrite) {
    const original = outputFilename(folder, number, format);

    // Overwrite mode always uses the canonical basename.
    if (overwrite) {
        return original;
    }

    // Treat an image in any supported format as an existing version.
    if (!findExistingImageFile(original)) {
        return original;
    }

    const parsed = path.parse(original);
    let suffix = 2;

    while (
        findExistingImageFile(
            path.join(parsed.dir, `${parsed.name}_${suffix}${parsed.ext}`)
        )
    ) {
        suffix++;
    }

    return path.join(
        parsed.dir,
        `${parsed.name}_${suffix}${parsed.ext}`
    );
}

export function nextImageVariantFilename(filename, format) {
    const parsed = path.parse(filename);
    const extension = normalizeImageFormat(format);
    let suffix = 2;
    let candidate;

    do {
        candidate = path.join(
            parsed.dir,
            `${parsed.name}_${suffix}.${extension}`
        );
        suffix++;
    } while (findExistingImageFile(candidate));

    return candidate;
}

export function saveJson(filename, data) {
    fs.writeFileSync(
        filename,
        JSON.stringify(data, null, 2),
        "utf8"
    );
}
