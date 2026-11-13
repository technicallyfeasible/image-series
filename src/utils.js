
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

export function outputFilename(folder, number, format) {
    const prefix = path.basename(folder);

    return path.join(
        folder,
        `${prefix} ${String(number).padStart(3, "0")}.${format}`
    );
}

export function rerenderOutputFilename(folder, number, format, overwrite) {
    const original = outputFilename(folder, number, format);

    // Overwrite mode always uses the original filename.
    if (overwrite || !fs.existsSync(original)) {
        return original;
    }

    const parsed = path.parse(original);
    let suffix = 2;

    // Find the next available version.
    while (fs.existsSync(
        path.join(parsed.dir, `${parsed.name}_${suffix}${parsed.ext}`)
    )) {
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
