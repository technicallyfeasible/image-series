import fs from "node:fs";
import path from "node:path";

import { CONFIG } from "./config.js";
import { costUsdFromResponse } from "./costs.js";
import { formatDuration } from "./utils.js";

function validatePlannerImages(input) {
    for (const message of input) {
        for (const item of message.content || []) {
            if (
                item.type === "input_image" &&
                item.image_url?.startsWith("data:image/webp;")
            ) {
                throw new Error(
                    "Grok planner reference images must be JPEG or PNG; convert WebP reference sheets before planning."
                );
            }
        }
    }
}

export async function createPlannerResponse(client, input, schema, schemaName) {
    validatePlannerImages(input);

    const stream = await client.responses.create({
        model: CONFIG.grokPlannerModel,
        input,
        store: false,
        stream: true,
        ...(CONFIG.grokPlannerEffort && {
            reasoning: { effort: CONFIG.grokPlannerEffort }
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

    let completedResponse = null;
    let streamedOutputText = "";
    for await (const event of stream) {
        if (event.type === "response.output_text.delta") {
            streamedOutputText += event.delta || "";
        } else if (event.type === "response.completed") {
            completedResponse = event.response;
        } else if (event.type === "response.incomplete") {
            throw new Error(
                `Grok planner response was incomplete: ${JSON.stringify(event.response?.incomplete_details || {})}`
            );
        } else if (event.type === "response.failed") {
            throw new Error(
                `Grok planner response failed: ${event.response?.error?.message || JSON.stringify(event.response?.error || {})}`
            );
        }
    }

    if (!completedResponse) {
        throw new Error("Grok planner stream ended without a completed response.");
    }

    const outputText = completedResponse.output_text ||
        completedResponse.output?.flatMap(item =>
            item.type === "message"
                ? item.content
                    ?.filter(content => content.type === "output_text")
                    .map(content => content.text)
                : []
        ).join("") ||
        streamedOutputText;

    if (typeof outputText !== "string" || !outputText.trim()) {
        const outputTypes = (completedResponse.output || [])
            .map(item => item.type)
            .join(", ") || "none";
        throw new Error(
            `Grok planner completed without text output (status: ${completedResponse.status || "unknown"}; output items: ${outputTypes}).`
        );
    }

    return {
        ...completedResponse,
        output_text: outputText,
        costUsd: costUsdFromResponse(completedResponse)
    };
}

const MIME_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp"
};

const SUPPORTED_ASPECT_RATIOS = new Set([
    "1:1",
    "16:9",
    "9:16",
    "4:3",
    "3:4",
    "3:2",
    "2:3",
    "2:1",
    "1:2",
    "19.5:9",
    "9:19.5",
    "20:9",
    "9:20",
    "21:9",
    "5:2"
]);

function getAspectRatio(orientation) {
    const parts = CONFIG.aspectRatio.split(":").map(Number);

    if (
        parts.length !== 2 ||
        !parts.every(value => Number.isFinite(value) && value > 0)
    ) {
        throw new Error(
            `Invalid IMAGE_ASPECT_RATIO for Grok: ${CONFIG.aspectRatio}`
        );
    }

    const [first, second] = parts;
    const ratio = orientation === "portrait"
        ? `${Math.min(first, second)}:${Math.max(first, second)}`
        : `${Math.max(first, second)}:${Math.min(first, second)}`;

    if (!SUPPORTED_ASPECT_RATIOS.has(ratio)) {
        throw new Error(
            `Grok does not support aspect ratio ${ratio}. ` +
            `Supported ratios: ${[...SUPPORTED_ASPECT_RATIOS].join(", ")}`
        );
    }

    return ratio;
}

function loadImageDataUrl(filename) {
    if (!fs.existsSync(filename)) {
        throw new Error(`Reference image not found: ${filename}`);
    }

    const ext = path.extname(filename).toLowerCase();
    const mimeType = MIME_TYPES[ext];

    if (!mimeType) {
        throw new Error(`Unsupported image format: ${filename}`);
    }

    const base64 = fs.readFileSync(filename).toString("base64");
    return `data:${mimeType};base64,${base64}`;
}

function createApiError(status, payload, api = "image") {
    const message =
        payload?.error?.message ||
        payload?.message ||
        `Grok ${api} API request failed with HTTP ${status}.`;

    const error = new Error(message);
    error.status = status;
    error.code = payload?.error?.code || payload?.code;
    error.type = payload?.error?.type || payload?.type;
    error.response = { status, data: payload };

    return error;
}

export async function generateImage(_client, {
    prompt,
    imageFiles,
    orientation
}) {
    if (!CONFIG.grokApiKey) {
        throw new Error("GROK_API_KEY is missing.");
    }

    if (imageFiles.length > 5) {
        throw new Error(
            `Grok supports up to five reference images; received ${imageFiles.length}.`
        );
    }

    const images = imageFiles.map(filename => ({
        type: "image_url",
        url: loadImageDataUrl(filename)
    }));

    const payload = {
        model: CONFIG.grokImageModel,
        prompt,
        images,
        aspect_ratio: getAspectRatio(orientation),
        resolution: CONFIG.grokImageResolution,
        quality: CONFIG.grokImageQuality,
        response_format: "b64_json"
    };

    const response = await fetch("https://api.x.ai/v1/images/edits", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${CONFIG.grokApiKey}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
    });

    const result = await response.json().catch(() => null);

    if (!response.ok) {
        throw createApiError(response.status, result);
    }

    const image = result?.data?.[0];

    if (image?.b64_json) {
        return {
            buffer: Buffer.from(image.b64_json, "base64"),
            mimeType: image.mime_type || image.mimeType || null,
            costUsd: costUsdFromResponse(result)
        };
    }

    // Defensive fallback in case the endpoint returns a temporary URL.
    if (image?.url) {
        const imageResponse = await fetch(image.url);

        if (!imageResponse.ok) {
            throw new Error(
                `Could not download Grok image: HTTP ${imageResponse.status}.`
            );
        }

        return {
            buffer: Buffer.from(await imageResponse.arrayBuffer()),
            mimeType: imageResponse.headers.get("content-type") ||
                image.mime_type ||
                null,
            costUsd: costUsdFromResponse(result)
        };
    }

    throw new Error(
        `Grok returned no image data: ${JSON.stringify(result)}`
    );
}

export async function generateVideo(_client, {
    prompt,
    imageFile,
    lastFrameFile = null,
    characterFiles = [],
    duration
}) {
    if (!CONFIG.grokApiKey) {
        throw new Error("GROK_API_KEY is missing (required by VIDEO_API=grok).");
    }

    const headers = {
        Authorization: `Bearer ${CONFIG.grokApiKey}`,
        "Content-Type": "application/json"
    };
    const baseUrl = CONFIG.grokApiBaseUrl.replace(/\/$/, "");
    const payload = {
        model: CONFIG.grokVideoModel,
        prompt,
        ...(imageFile ? { image: { url: loadImageDataUrl(imageFile) } } : {}),
        ...(lastFrameFile ? { last_frame: { url: loadImageDataUrl(lastFrameFile) } } : {}),
        ...(characterFiles.length
            ? { reference_images: characterFiles.map(filename => ({ url: loadImageDataUrl(filename) })) }
            : {}),
        duration: duration ?? CONFIG.grokVideoDuration,
        resolution: CONFIG.grokVideoResolution
    };
    const startResponse = await fetch(`${baseUrl}/videos/generations`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(CONFIG.grokVideoTimeoutMs)
    });
    const startPayload = await startResponse.json().catch(() => null);
    if (!startResponse.ok) throw createApiError(startResponse.status, startPayload, "video");
    if (!startPayload?.request_id) {
        throw new Error("Grok video API did not return a request_id.");
    }

    const deadline = Date.now() + CONFIG.grokVideoTimeoutMs;
    while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, CONFIG.grokVideoPollIntervalMs));
        const statusResponse = await fetch(
            `${baseUrl}/videos/${encodeURIComponent(startPayload.request_id)}`,
            {
                headers: { Authorization: headers.Authorization },
                signal: AbortSignal.timeout(CONFIG.grokVideoTimeoutMs)
            }
        );
        const statusPayload = await statusResponse.json().catch(() => null);
        if (!statusResponse.ok) throw createApiError(statusResponse.status, statusPayload, "video");
        if (statusPayload?.status === "failed") {
            throw createApiError(500, statusPayload, "video");
        }
        if (statusPayload?.status === "done") {
            if (!statusPayload.video?.url) {
                throw new Error("Grok video API completed without a video URL.");
            }
            const videoResponse = await fetch(statusPayload.video.url, {
                signal: AbortSignal.timeout(CONFIG.grokVideoTimeoutMs)
            });
            if (!videoResponse.ok) {
                throw new Error(`Could not download generated video (${videoResponse.status}).`);
            }
            return {
                buffer: Buffer.from(await videoResponse.arrayBuffer()),
                costUsd: costUsdFromResponse(statusPayload) ?? costUsdFromResponse(startPayload)
            };
        }
        console.log(
            `Video generation status: ${statusPayload?.status || "pending"}` +
            `${statusPayload?.progress !== undefined ? ` (${statusPayload.progress}%)` : ""}`
        );
    }

    throw new Error(`Grok video generation timed out after ${formatDuration(CONFIG.grokVideoTimeoutMs)}.`);
}

export function isModerationError(error) {
    const details = JSON.stringify(error.response?.data || {});
    const message = `${error.message || ""} ${details}`;

    return /moderation|safety|sexual|policy|blocked|disallowed|prohibited|violation/i.test(
        message
    );
}
