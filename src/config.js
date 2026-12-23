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

if (!["openai", "grok", "byteplus"].includes(imageApi)) {
    throw new Error(
        `Invalid IMAGE_API: ${imageApi}. Supported values: openai, grok, byteplus.`
    );
}

const plannerApi = (process.env.PLANNER_API || "openai").trim().toLowerCase();
if (!["openai", "grok"].includes(plannerApi)) {
    throw new Error(
        `Invalid PLANNER_API: ${plannerApi}. Supported values: openai, grok.`
    );
}

const videoApi = (process.env.VIDEO_API || "grok").trim().toLowerCase();
if (videoApi !== "grok") {
    throw new Error(`Invalid VIDEO_API: ${videoApi}. Supported value: grok.`);
}
const grokVideoDuration = getNumber("GROK_VIDEO_DURATION", 8);
if (!Number.isInteger(grokVideoDuration) || grokVideoDuration < 1 || grokVideoDuration > 15) {
    throw new Error("Invalid GROK_VIDEO_DURATION: expected an integer from 1 to 15.");
}
const grokVideoResolution = (process.env.GROK_VIDEO_RESOLUTION || "720p").trim().toLowerCase();
if (!["480p", "720p"].includes(grokVideoResolution)) {
    throw new Error("Invalid GROK_VIDEO_RESOLUTION: supported values are 480p and 720p for reference-to-video.");
}
const grokVideoPollIntervalMs = getNumber("GROK_VIDEO_POLL_INTERVAL_MS", 5000);
if (!Number.isInteger(grokVideoPollIntervalMs) || grokVideoPollIntervalMs < 250) {
    throw new Error("Invalid GROK_VIDEO_POLL_INTERVAL_MS: expected an integer of at least 250.");
}
const grokVideoTimeoutMs = getNumber("GROK_VIDEO_TIMEOUT_MS", 900000);
if (!Number.isInteger(grokVideoTimeoutMs) || grokVideoTimeoutMs < 1000) {
    throw new Error("Invalid GROK_VIDEO_TIMEOUT_MS: expected an integer of at least 1000.");
}

const openaiPlannerEffort = (process.env.OPENAI_PLANNER_EFFORT || "")
    .trim().toLowerCase();
if (
    openaiPlannerEffort &&
    !["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(openaiPlannerEffort)
) {
    throw new Error(
        `Invalid OPENAI_PLANNER_EFFORT: ${openaiPlannerEffort}. ` +
        "Supported values depend on the selected model; common values are none, minimal, low, medium, high, xhigh, max."
    );
}

const grokPlannerEffort = (process.env.GROK_PLANNER_EFFORT || "medium")
    .trim().toLowerCase();
if (
    grokPlannerEffort &&
    !["low", "medium", "high", "xhigh"].includes(grokPlannerEffort)
) {
    throw new Error(
        `Invalid GROK_PLANNER_EFFORT: ${grokPlannerEffort}. ` +
        "Supported values for the default Grok planner model: low, medium, high, xhigh."
    );
}

const moderationFallback = (process.env.MODERATION_FALLBACK || "")
    .trim().toLowerCase();
if (
    moderationFallback &&
    !["openai", "grok", "byteplus"].includes(moderationFallback)
) {
    throw new Error(
        `Invalid MODERATION_FALLBACK: ${moderationFallback}. ` +
        "Supported values: openai, grok, byteplus."
    );
}
if (moderationFallback && moderationFallback === imageApi) {
    throw new Error("MODERATION_FALLBACK must differ from IMAGE_API.");
}

const qualityGateEnabledSetting = process.env.QUALITY_GATE_ENABLED;
if (qualityGateEnabledSetting !== undefined && !["true", "false"].includes(qualityGateEnabledSetting.toLowerCase())) {
    throw new Error("Invalid QUALITY_GATE_ENABLED: expected true or false.");
}
const qualityGateEnabled = qualityGateEnabledSetting?.toLowerCase() === "true";
const qualityGateIncludeReferencesSetting = process.env.QUALITY_GATE_INCLUDE_REFERENCES;
if (
    qualityGateIncludeReferencesSetting !== undefined &&
    !["true", "false"].includes(qualityGateIncludeReferencesSetting.toLowerCase())
) {
    throw new Error("Invalid QUALITY_GATE_INCLUDE_REFERENCES: expected true or false.");
}
const qualityGateIncludeReferences = qualityGateIncludeReferencesSetting?.toLowerCase() === "true";
const qualityGateApi = (process.env.QUALITY_GATE_API || "openai").trim().toLowerCase();
if (!["openai", "grok", "byteplus"].includes(qualityGateApi)) {
    throw new Error(`Invalid QUALITY_GATE_API: ${qualityGateApi}. Supported values: openai, grok, byteplus.`);
}
const qualityGateRetries = getNumber("QUALITY_GATE_RETRIES", 2);
if (!Number.isInteger(qualityGateRetries) || qualityGateRetries < 0) {
    throw new Error("Invalid QUALITY_GATE_RETRIES: expected a non-negative integer.");
}

const maxReferenceImages = getNumber("MAX_REFERENCE_IMAGES", 5);
if (!Number.isInteger(maxReferenceImages) || maxReferenceImages < 2 || maxReferenceImages > 5) {
    throw new Error("Invalid MAX_REFERENCE_IMAGES: expected an integer from 2 to 5.");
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

const imageFormatConvertTo = (process.env.IMAGE_FORMAT_CONVERT_TO || "")
    .trim()
    .toLowerCase();
if (imageFormatConvertTo && imageFormatConvertTo !== "jpg") {
    throw new Error(
        `Invalid IMAGE_FORMAT_CONVERT_TO: ${imageFormatConvertTo}. Supported value: jpg.`
    );
}

const imageFormatConvertJpgQuality = getNumber(
    "IMAGE_FORMAT_CONVERT_JPG_QUALITY",
    95
);
if (
    !Number.isInteger(imageFormatConvertJpgQuality) ||
    imageFormatConvertJpgQuality < 1 ||
    imageFormatConvertJpgQuality > 100
) {
    throw new Error(
        "Invalid IMAGE_FORMAT_CONVERT_JPG_QUALITY: expected an integer from 1 to 100."
    );
}

const openaiImageQuality = process.env.OPENAI_IMAGE_QUALITY || "high";

const grokImageQuality =
    (process.env.GROK_IMAGE_QUALITY || "auto").trim().toLowerCase();

if (!["low", "medium", "auto"].includes(grokImageQuality)) {
    throw new Error(
        `Invalid GROK_IMAGE_QUALITY: ${grokImageQuality}. ` +
        "Supported values: low, medium, auto."
    );
}

export const CONFIG = {
    // OpenAI credentials are shared by OpenAI planning and image generation.
    apiKey: process.env.OPENAI_API_KEY,

    plannerApi,
    plannerModel:
        process.env.OPENAI_PLANNER_MODEL || "gpt-6.1-terra",
    openaiPlannerEffort,
    grokPlannerModel:
        process.env.GROK_PLANNER_MODEL || "grok-4.7",
    grokPlannerEffort,
    grokApiBaseUrl:
        process.env.GROK_API_BASE_URL || "https://api.x.ai/v1",

    videoApi,
    grokVideoModel: process.env.GROK_VIDEO_MODEL || "grok-imagine-video-1.5",
    grokVideoDuration,
    grokVideoResolution,
    grokVideoPollIntervalMs,
    grokVideoTimeoutMs,
    videoPromptFile: path.join(projectRoot, "prompts", "video-generation.hbs"),
    videoTransitionPromptFile: path.join(projectRoot, "prompts", "video-transition.hbs"),
    videoEndFramePromptFile: path.join(projectRoot, "prompts", "video-end-frame.hbs"),

    // OpenAI image settings.
    imageModel:
        process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.6-sunburst",

    // Image provider selection and Grok settings.
    imageApi,
    moderationFallback,
    qualityGateEnabled,
    qualityGateIncludeReferences,
    qualityGateApi,
    qualityGateModel: process.env.QUALITY_GATE_MODEL || "",
    qualityGateRetries,
    grokApiKey: process.env.GROK_API_KEY,
    grokImageModel:
        process.env.GROK_IMAGE_MODEL || "grok-imagine-image-2.0",
    grokImageResolution,
    grokImageQuality,

    // BytePlus ModelArk image settings.
    byteplusApiKey: process.env.BYTEPLUS_API_KEY,
    byteplusEndpoint: process.env.BYTEPLUS_ENDPOINT ||
        "https://ark.ap-southeast.bytepluses.com/api/v3/images/generations",
    byteplusImageModel:
        process.env.BYTEPLUS_IMAGE_MODEL || "dola-seedream-5-0-pro-260628",

    openaiImageQuality,

    // OpenAI JPEG/WebP encoding compression (0-100; 100 is the default).
    openaiOutputCompression,

    imageFormat:
        process.env.IMAGE_FORMAT || "jpeg",

    imageFormatConvertTo: imageFormatConvertTo || null,
    imageFormatConvertJpgQuality,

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

    // Shared provider-safe ceiling; Grok Imagine edits accept up to five
    // source images. Generation reserves slots for location/continuity.
    maxReferenceImages,

    outlineFile: "series-outline.json",
    planFile: "series-prompts.json",
};
