import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(srcDir, "..");

dotenv.config({
    path: path.join(projectRoot, ".env")
});

function getNumber(name, defaultValue) {
    const value = process.env[name];
    if (value === undefined) return defaultValue;

    const number = Number(value);
    if (!Number.isFinite(number)) {
        throw new Error(`Invalid numeric setting: ${name}`);
    }

    return number;
}

const imageApi = (process.env.IMAGE_API || "openai").trim().toLowerCase();

if (!["openai", "grok"].includes(imageApi)) {
    throw new Error(
        `Invalid IMAGE_API: ${imageApi}. Supported values: openai, grok.`
    );
}


const grokImageResolution =
    (process.env.GROK_IMAGE_RESOLUTION || "1.5k").trim().toLowerCase();

if (!["1k", "1.5k", "2k"].includes(grokImageResolution)) {
    throw new Error(
        `Invalid GROK_IMAGE_RESOLUTION: ${grokImageResolution}. ` +
        "Supported values: 1k, 1.5k, 2k."
    );
}

const openaiOutputCompression = getNumber(
    "OPENAI_OUTPUT_COMPRESSION",
    100
);

if (
    !Number.isInteger(openaiOutputCompression) ||
    openaiOutputCompression < 0 ||
    openaiOutputCompression > 100
) {
    throw new Error(
        "Invalid OPENAI_OUTPUT_COMPRESSION: expected an integer from 0 to 100."
    );
}

const grokImageQuality =
    (process.env.GROK_IMAGE_QUALITY || "auto").trim().toLowerCase();

if (!["low", "medium", "auto"].includes(grokImageQuality)) {
    throw new Error(
        `Invalid GROK_IMAGE_QUALITY: ${grokImageQuality}. ` +
        "Supported values: low, medium, auto."
    );
}

export const CONFIG = {
    // OpenAI remains the provider for planning, regardless of IMAGE_API.
    apiKey: process.env.OPENAI_API_KEY,

    plannerModel:
        process.env.OPENAI_PLANNER_MODEL || "gpt-6.1-terra",

    // OpenAI image settings.
    imageModel:
        process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.6-sunburst",

    // Image provider selection and Grok settings.
    imageApi,
    grokApiKey: process.env.GROK_API_KEY,
    grokImageModel:
        process.env.GROK_IMAGE_MODEL || "grok-imagine-image-2.0",
    grokImageResolution,
    grokImageQuality,

    imageQuality:
        process.env.IMAGE_QUALITY || "high",

    // OpenAI JPEG/WebP encoding compression (0-100; 100 is the default).
    openaiOutputCompression,

    imageFormat:
        process.env.IMAGE_FORMAT || "jpeg",

    imageLongEdge:
        getNumber("IMAGE_LONG_EDGE", 2560),

    aspectRatio:
        process.env.IMAGE_ASPECT_RATIO || "16:9",

    overwriteImages:
        process.env.OVERWRITE_IMAGES === "true",

    continuityPromptFile: path.join(
        projectRoot,
        "prompts",
        "continuity-prompt.md"
    ),

    moderationErrorRetries: getNumber(
        "MODERATION_ERROR_RETRIES",
        1
    ),

    outlineFile: "series-outline.json",
    planFile: "series-prompts.json",
};
