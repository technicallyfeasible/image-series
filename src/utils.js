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

export function saveJson(filename, data) {
    fs.writeFileSync(
        filename,
        JSON.stringify(data, null, 2),
        "utf8"
    );
}
