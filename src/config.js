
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

export const CONFIG = {
    apiKey: process.env.OPENAI_API_KEY,

    plannerModel:
        process.env.OPENAI_PLANNER_MODEL || "gpt-6.1-terra",

    imageModel:
        process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.6-sunburst",

    imageQuality:
        process.env.IMAGE_QUALITY || "high",

    imageFormat:
        process.env.IMAGE_FORMAT || "png",

    imageLongEdge:
        getNumber("IMAGE_LONG_EDGE", 2560),

    aspectRatio:
        process.env.IMAGE_ASPECT_RATIO || "3:2",

    generateImages:
        process.env.GENERATE_IMAGES !== "false",

    overwriteImages:
        process.env.OVERWRITE_IMAGES === "true",

    basePromptFile:
        path.join(projectRoot, "prompts", "base-prompt.md"),

    continuityPromptFile: path.join(
        projectRoot,
        "prompts",
        "continuity-prompt.md"
    ),

    planFile: "prompts.json"
};
