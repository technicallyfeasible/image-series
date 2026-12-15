import fs from "node:fs";
import path from "node:path";
import { toFile } from "openai";

import { CONFIG } from "./config.js";

export async function createPlannerResponse(client, input, schema, schemaName) {
    const response = await client.responses.create({
        model: CONFIG.plannerModel,
        input,
        ...(CONFIG.openaiPlannerEffort && {
            reasoning: { effort: CONFIG.openaiPlannerEffort }
        }),
        text: {
            format: {
                type: "json_schema",
                name: schemaName,
                strict: true,
                schema
            }
        }
    });

    return {
        ...response,
        costUsd: null
    };
}

// OpenAI's Images API uses multipart uploads. Assign MIME types explicitly
// so local image files are not sent as application/octet-stream.
async function loadImage(filename) {
    if (!fs.existsSync(filename)) {
        throw new Error(`Reference image not found: ${filename}`);
    }

    const ext = path.extname(filename).toLowerCase();

    const mimeTypes = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp"
    };

    const mimeType = mimeTypes[ext];

    if (!mimeType) {
        throw new Error(`Unsupported image format: ${filename}`);
    }

    return toFile(
        fs.createReadStream(filename),
        path.basename(filename),
        { type: mimeType }
    );
}

export async function generateImage(client, {
    prompt,
    imageFiles,
    width,
    height
}) {
    const images = await Promise.all(imageFiles.map(loadImage));

    const result = await client.images.edit({
        model: CONFIG.imageModel,
        image: images,
        prompt,
        size: `${width}x${height}`,
        quality: CONFIG.openaiImageQuality,
        output_format: CONFIG.imageFormat,
        ...(["jpeg", "jpg", "webp"].includes(
            CONFIG.imageFormat.toLowerCase()
        ) && {
            output_compression: CONFIG.openaiOutputCompression
        })
    });

    const imageData = result?.data?.[0]?.b64_json;

    if (!imageData) {
        throw new Error("OpenAI returned no image data.");
    }

    return {
        buffer: Buffer.from(imageData, "base64"),
        mimeType: null,
        costUsd: null
    };
}

export function isModerationError(error) {
    return (
        error.code === "moderation_blocked" ||
        error.type === "image_generation_user_error"
    );
}
