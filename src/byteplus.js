import fs from "node:fs";
import path from "node:path";
import Handlebars from "handlebars";

import { CONFIG, projectRoot } from "./config.js";
import { getImageDimensions, readText } from "./utils.js";

const MIME_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp"
};

const byteplusImageGuidanceTemplate = Handlebars.compile(
    readText(path.join(projectRoot, "prompts", "byteplus-image-guidance.hbs")),
    { noEscape: true }
);

function imageDataUrl(filename) {
    if (!fs.existsSync(filename)) throw new Error(`Reference image not found: ${filename}`);
    const mimeType = MIME_TYPES[path.extname(filename).toLowerCase()];
    if (!mimeType) throw new Error(`Unsupported image format: ${filename}`);
    return `data:${mimeType};base64,${fs.readFileSync(filename).toString("base64")}`;
}

function outputAspectRatio(orientation) {
    const [width, height] = CONFIG.aspectRatio.split(":").map(Number);
    return orientation === "portrait"
        ? `${Math.min(width, height)}:${Math.max(width, height)}`
        : `${Math.max(width, height)}:${Math.min(width, height)}`;
}

function createApiError(status, payload) {
    const message = payload?.error?.message || payload?.message ||
        `BytePlus ModelArk image API request failed with HTTP ${status}.`;
    const error = new Error(message);
    error.status = status;
    error.code = payload?.error?.code || payload?.code;
    error.type = payload?.error?.type || payload?.type;
    error.response = { status, data: payload };
    return error;
}

export async function generateImage(_client, { prompt, imageFiles, orientation, width, height }) {
    if (!CONFIG.byteplusApiKey) throw new Error("BYTEPLUS_API_KEY is missing.");
    const dimensions = Number.isInteger(width) && Number.isInteger(height)
        ? { width, height }
        : getImageDimensions(orientation, CONFIG.imageLongEdge, CONFIG.aspectRatio);
    const images = imageFiles.map(imageDataUrl);
    const promptWithOutputGuidance = [
        prompt,
        byteplusImageGuidanceTemplate({
            orientation,
            aspectRatio: outputAspectRatio(orientation)
        })
    ].join("\n\n");
    const payload = {
        model: CONFIG.byteplusImageModel,
        prompt: promptWithOutputGuidance,
        image: images,
        size: `${dimensions.width}x${dimensions.height}`,
        watermark: false,
        response_format: "b64_json",
        output_format: CONFIG.imageFormat.toLowerCase() === "png" ? "png" : "jpeg"
    };
    const response = await fetch(CONFIG.byteplusEndpoint, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${CONFIG.byteplusApiKey}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw createApiError(response.status, result);
    const image = result?.data?.[0];
    if (image?.b64_json) {
        return { buffer: Buffer.from(image.b64_json, "base64"), mimeType: image.output_format ? `image/${image.output_format}` : null, costUsd: null };
    }
    if (image?.url) {
        const download = await fetch(image.url);
        if (!download.ok) throw new Error(`Could not download BytePlus image: HTTP ${download.status}.`);
        return { buffer: Buffer.from(await download.arrayBuffer()), mimeType: download.headers.get("content-type") || null, costUsd: null };
    }
    throw new Error(`BytePlus ModelArk returned no image data: ${JSON.stringify(result)}`);
}

export function isModerationError(error) {
    const details = JSON.stringify(error.response?.data || {});
    return /moderation|safety|sexual|policy|blocked|disallowed|prohibited|violation/i.test(
        `${error.message || ""} ${details}`
    );
}
